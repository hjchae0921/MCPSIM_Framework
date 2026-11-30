"""Explain one contour of a completed run from the same VTK field and scalar mode it shows."""

import base64
import json
import os
from pathlib import Path
import subprocess
import sys

from pydantic import ValidationError

from codegen import PROJECT_ROOT, worker_environment
from common.models import completion_options
from common.schema import Record, generation_schema
from web.host import UserError

from .agent import REPORT_MODEL, REPORT_REASONING, ReportText

AXES = "xyz"


class ResultDraft(Record):
    text: ReportText


def reported_contour(manifest):
    """The overview contour the explanation describes: the first rendered field, its value or
    magnitude. The report page selects the same field and mode in its contour picker."""
    for item in manifest.get("fields", []):
        images = {image["mode"]: image for image in item.get("images", [])}
        mode = "value" if not item["shape"] or len(images) == 1 else "magnitude"
        if item.get("status") == "succeeded" and mode in images:
            return item, mode, images[mode]
    return None


def describe_mode(item, mode):
    if mode == "value":
        return "the scalar value of the field"
    if mode == "magnitude":
        return "the Euclidean magnitude of the vector at each point (all components combined)"
    index = int(mode.removeprefix("component_"))
    axis = AXES[index] if item["shape"] == [3] else str(index)
    return f"component {index} of the vector (the {axis}-direction component)"


def views_for(folder, item, mode):
    """Render, or reuse, the six views and statistics of this field and mode."""
    index = next(i for i, f in enumerate(json.loads((folder / "results/manifest.json")
                                                    .read_text())["fields"])
                 if f["name"] == item["name"])
    summary = folder / "results/report" / f"field_{index}_{mode}" / "summary.json"
    if not summary.is_file():
        executable = os.environ.get("FENICSX_SOLVER_PYTHON") or sys.executable
        with (folder / "results/report_views.log").open("w") as log:
            result = subprocess.run(
                [executable, "-B", "-m", "codegen.contours", "--run-dir", str(folder),
                 "--views", item["name"], mode],
                cwd=PROJECT_ROOT, env=worker_environment(), stdout=log,
                stderr=subprocess.STDOUT, timeout=300,
            )
        if result.returncode or not summary.is_file():
            raise UserError("결과 그림의 6방향 등치도를 만들지 못했습니다. report_views.log를 확인해 주세요.", 500)
    return json.loads(summary.read_text())


def analyze(host, cards, context, folder, language, *, model=REPORT_MODEL,
            reasoning=REPORT_REASONING):
    folder = Path(folder)
    manifest_path = folder / "results/manifest.json"
    if not manifest_path.is_file():
        return None
    manifest = json.loads(manifest_path.read_text())
    chosen = reported_contour(manifest)
    if chosen is None:
        return None
    item, mode, image = chosen
    summary = views_for(folder, item, mode)
    if summary["field"] != item["name"] or summary["mode"] != mode:
        raise UserError("결과 설명과 등치도의 필드가 일치하지 않습니다.", 500)
    if (summary["min"], summary["max"]) != (image["min"], image["max"]):
        raise UserError("결과 설명의 수치 범위가 등치도와 일치하지 않습니다. 등치도를 다시 생성해 주세요.", 409)
    payload = {
        "language": language,
        "initial_request": context.get("initial_request"),
        "function_space_card": cards["function_space"],
        "boundary_card": cards["boundary_conditions"],
        "weak_form_parameters": {
            key: cards["weak_form"].get(key)
            for key in ("constitutive_parameters", "boundary_parameters", "source_parameters")
        },
        "displayed_field": {
            "name": item["name"],
            "quantity": item.get("quantity"),
            "shape": item["shape"],
            "mode": mode,
            "shown_quantity": describe_mode(item, mode),
            "source": f"{manifest.get('source')}: results/{summary['source_file']}",
        },
        "numerical_summary": {
            key: summary[key]
            for key in ("points", "min", "max", "mean", "min_location", "max_location",
                        "surface_min", "surface_max", "bounds_min", "bounds_max",
                        "coordinate_unit", "value_unit")
        },
        "value_unit_note": (
            "Values are solver values in the card's unit system; no unit conversion was applied."
        ),
        "contour_display": {
            "colormap": summary["colormap"],
            "color_range": summary["color_range"],
            "geometry": manifest.get("geometry", "undeformed"),
            "views": [view["view"] for view in summary["views"]],
        },
        "region_correspondence": summary["regions"],
    }
    content = [{"type": "text", "text": json.dumps(payload, ensure_ascii=False)}]
    for view in summary["views"]:
        data = base64.b64encode((folder / view["path"]).read_bytes()).decode()
        content += [{"type": "text", "text": f"View {view['view']}"},
                    {"type": "image_url", "image_url": {"url": "data:image/png;base64," + data}}]
    prompt = Path(__file__).with_name("result_prompt.txt").read_text()
    result = host.client(model).chat.completions.create(
        model=model,
        **completion_options(model, 4000, reasoning),
        messages=[{"role": "system", "content": prompt}, {"role": "user", "content": content}],
        response_format={"type": "json_schema", "json_schema": {
            "name": "result_explanation", "strict": True,
            "schema": generation_schema(ResultDraft.model_json_schema()),
        }},
    )
    choice = result.choices[0]
    if choice.finish_reason != "stop" or not choice.message.content:
        raise UserError("결과 설명 생성이 완료되지 않았습니다. 다시 시도해 주세요.", 502)
    try:
        draft = ResultDraft.model_validate_json(choice.message.content)
    except ValidationError:
        raise UserError("결과 설명 응답의 양식을 확인할 수 없습니다. 다시 시도해 주세요.", 502) from None
    return {
        "field": item["name"],
        "mode": mode,
        "image": image["path"],
        "text": draft.text,
        "summary": payload["numerical_summary"],
        "views": [view["path"] for view in summary["views"]],
        "model": result.model,
        "reasoning": reasoning,
    }
