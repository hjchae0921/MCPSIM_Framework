"""Store report explanations next to the completed run whose cards they describe."""

import json
from functools import lru_cache
from threading import Lock

from boundary_condition_agent.mesh import read_mesh
from codegen.cards import source_signature
from codegen.runner import write_json
from reporter_agent.agent import generate
from reporter_agent.result_analysis import analyze
from web.host import UserError


_generation_lock = Lock()


@lru_cache(maxsize=2)
def mesh_preview(mesh_path):
    """Render the archived input mesh, even if the authoring session has changed."""
    try:
        _, preview = read_mesh(mesh_path, mesh_path.name)
    except Exception as error:  # Gmsh also raises plain Exception for invalid mesh files.
        raise UserError("실행에 저장된 Gmsh 형상을 읽을 수 없습니다.", 422) from error
    return json.dumps(preview, separators=(",", ":")).encode()


def cached_report(path):
    if path.is_file():
        report = json.loads(path.read_text())
        if report["equations"].get("applied_weak_form") and "boundary_rows" in report:
            return report
    return None


def with_result_analysis(codegen, report, cards, context, folder, language, cache):
    """Attach the explanation of the reported contour once its VTK contour exists."""
    if report.get("result_analysis"):
        return report
    report["result_analysis"] = analyze(codegen.selection.host, cards, context, folder, language)
    write_json(cache, report)
    return report


def report_for_run(codegen, data):
    session_id = data.get("session_id")
    folder = codegen.path(session_id, data.get("run_id"))
    language = data.get("language", "ko")
    if language not in ("ko", "en"):
        raise UserError("지원하는 보고서 언어를 선택해 주세요.")
    status_file = folder / "status.json"
    if not status_file.is_file():
        raise UserError("실행을 찾을 수 없습니다.", 404)
    status = json.loads(status_file.read_text())
    if status["status"] != "succeeded":
        raise UserError("해석 완료 후 보고서를 볼 수 있습니다.", 409)
    cache = folder / f"report.{language}.json"
    cards = json.loads((folder / "input.json").read_text())["cards"]
    with _generation_lock:
        context_file = folder / "report_context.json"
        if context_file.is_file():
            context = json.loads(context_file.read_text())
        else:
            state = codegen.selection.load(session_id)
            if status["source_signature"] != source_signature(state):
                raise UserError("이전 실행의 정식화 카드를 현재 세션과 대조할 수 없습니다.", 409)
            context = {"initial_request": state.get("initial_request"),
                       "governing_equations": state["formulation"].get("governing_equations")}
        report = cached_report(cache)
        if report is None:
            report = generate(codegen.selection.host, cards, context, folder, language)
            write_json(cache, report)
        return with_result_analysis(codegen, report, cards, context, folder, language, cache)
