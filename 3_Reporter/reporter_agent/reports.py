"""Store report explanations next to the completed run whose cards they describe."""

import json
from concurrent.futures import ThreadPoolExecutor, as_completed
from functools import lru_cache
from threading import Lock

from boundary_condition_agent.mesh import read_mesh
from codegen.runner import write_json
from reporter_agent.agent import REPORT_LANGUAGES, REPORT_MODEL, REPORT_REASONING, Problem, Numerical, chapter
from reporter_agent.evidence import read_evidence, fingerprint
from reporter_agent.result_analysis import combined_analysis, field_evidence
from reporter_agent.derived_fields import prepare
from web.host import UserError


_lock_guard = Lock()
_run_locks = {}


@lru_cache(maxsize=2)
def mesh_preview(mesh_path):
    """Render the archived input mesh, even if the authoring session has changed."""
    try:
        _, preview = read_mesh(mesh_path, mesh_path.name)
    except Exception as error:  # Gmsh also raises plain Exception for invalid mesh files.
        raise UserError("실행에 저장된 Gmsh 형상을 읽을 수 없습니다.", 422) from error
    return json.dumps(preview, separators=(",", ":")).encode()


def report_for_run(codegen, data):
    folder = codegen.path(data.get("session_id"), data.get("run_id"))
    language = data.get("language", "ko")
    if language not in REPORT_LANGUAGES:
        raise UserError("지원하는 보고서 언어를 선택해 주세요.")
    model = data.get("report_model") or "z-ai/glm-5.3-flash"
    if model not in (REPORT_MODEL, "z-ai/glm-5.3-flash"):
        raise UserError("지원하는 보고서 모델을 선택해 주세요.")
    status_file = folder / "status.json"
    if not status_file.is_file():
        raise UserError("실행을 찾을 수 없습니다.", 404)
    if json.loads(status_file.read_text())["status"] != "succeeded":
        raise UserError("해석 완료 후 보고서를 볼 수 있습니다.", 409)
    cache = folder / f"report.{language}.v11.{model.replace('/', '-')}.{REPORT_REASONING}.json"
    with _lock_guard:
        generation_lock = _run_locks.setdefault(folder, Lock())
    with generation_lock:
        signature = fingerprint(folder)
        report = json.loads(cache.read_text()) if cache.is_file() else {}
        if not report:
            previous = cache.with_name(cache.name.replace(".v11.", ".v10."))
            if previous.is_file():
                old = json.loads(previous.read_text())
                report = {k: old[k] for k in ("signature", "language", "problem", "numerical") if k in old}
        if report.get("signature") != signature:
            report = {"signature": signature, "language": language}
        if report.get("complete"):
            return report
        cards = json.loads((folder / "input.json").read_text())["cards"]
        context_file = folder / "report_context.json"
        context = json.loads(context_file.read_text()) if context_file.is_file() else {}
        evidence, code = read_evidence(folder, cards)
        report["evidence"] = evidence
        report["problem_type"] = cards["weak_form"]["problem"].get("type")
        host = codegen.selection.host
        def physical():
            return chapter(host, Problem, "problem_prompt.txt", {
                "language": language, "request": context.get("initial_request"),
                "problem": cards["weak_form"]["problem"], "fields": evidence["spaces"],
                "formulation": cards["weak_form"]["formulation"], "display_equations": evidence["equations"],
                "parameters": evidence["parameters"], "parameter_usage": cards["weak_form"].get("parameter_usage"),
                "mesh": evidence["mesh"]}, model=model)

        def numerical():
            return chapter(host, Numerical, "numerical_prompt.txt", {
                "language": language, "cards": {k: cards[k] for k in ("function_space", "weak_form", "boundary_conditions", "solve")},
                "mesh": evidence["mesh"], "execution": evidence["execution"], "accepted_code": code}, model=model)

        def results():
            selected = context.get("derived_fields", [])
            fields, contours = [], []
            sources = [(folder, {})]
            if selected:
                sources.append((prepare(host, folder, cards, selected), {f["name"]: f for f in selected}))
            for source, relations in sources:
                manifest_path = source / "results/manifest.json"
                if not manifest_path.exists() and not relations:
                    continue
                manifest = json.loads(manifest_path.read_text())
                prefix = "" if source == folder else source.relative_to(folder).as_posix() + "/"
                found = set()
                for item in manifest["fields"]:
                    name = item["name"]
                    if relations and name not in relations:
                        continue
                    mode = "magnitude" if item["shape"] else "value"
                    image = next((i for i in item.get("images", []) if i["mode"] == mode), None)
                    if not image or item.get("status") != "succeeded":
                        raise UserError(f"{name} 컨투어를 확인해 주세요.", 422)
                    fields.append(field_evidence(source, item, mode, image, prefix, relations.get(name)))
                    found.add(name)
                    if relations:
                        for snapshot in item["images"]:
                            linked = {**snapshot, "path": prefix + snapshot["path"]}
                            if snapshot.get("scene"):
                                linked["scene"] = prefix + snapshot["scene"]
                            contours.append({"name": name, "unit": item["unit"], "image": linked,
                                             "vtu": prefix + "results/derived.vtu"})
                if relations.keys() - found:
                    raise UserError("선택된 파생량의 결과를 찾을 수 없습니다.", 422)
            synthesis = combined_analysis(host, cards, context, folder, language, evidence["execution"],
                                          fields, model) if fields else None
            return {"result_analysis": synthesis, "result_fields": fields, "derived_contours": contours}

        with ThreadPoolExecutor(max_workers=3) as pool:
            tasks = {pool.submit(fn):key for key,fn in (("problem",physical),("numerical",numerical),
                                                        ("result_analysis",results)) if key not in report}
            errors = []
            for task in as_completed(tasks):
                try:
                    value = task.result()
                except Exception as error:
                    errors.append(error)
                    continue
                if tasks[task] == "result_analysis":
                    report.update(value)
                else:
                    report[tasks[task]] = value
                report["signature"] = fingerprint(folder)
                write_json(cache, report)
            if errors:
                raise errors[0]
        report["signature"] = fingerprint(folder)
        report["complete"] = True
        write_json(cache, report)
        return report
