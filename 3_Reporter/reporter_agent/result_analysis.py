"""Ground one results chapter in labeled six-view panels and statistics for every field."""

import base64
import json
from io import BytesIO
import os
import subprocess
import sys

from PIL import Image, ImageDraw, ImageOps

from codegen import PROJECT_ROOT, worker_environment
from web.host import UserError

from .agent import Result, explain

AXES = "xyz"


def describe_mode(item, mode):
    if mode == "value":
        return "the scalar value of the field"
    if mode == "magnitude":
        if len(item["shape"]) == 2:
            return "the Frobenius norm of the tensor (square root of the sum of squared components)"
        return "the Euclidean magnitude of the vector at each stored sample (all components combined)"
    index = int(mode.removeprefix("component_"))
    axis = AXES[index] if item["shape"] == [3] else str(index)
    return f"component {index} of the vector (the {axis}-direction component)"


def views_for(folder, item, mode):
    """Render, or reuse, the six views and statistics of this field and mode."""
    index = next(i for i, f in enumerate(json.loads((folder / "results/manifest.json")
                                                    .read_text())["fields"])
                 if f["name"] == item["name"])
    summary = folder / "results/report" / f"field_{index}_{mode}" / "summary.json"
    cached = json.loads(summary.read_text()) if summary.is_file() else {}
    sources = [folder / "results" / file for file in item["files"]]
    mesh_file = folder / "input/mesh.msh"
    if mesh_file.is_file():
        sources.append(mesh_file)
    if (not cached or cached.get("association") not in ("point", "cell")
            or any(p.stat().st_mtime_ns > summary.stat().st_mtime_ns for p in sources)
            or len(cached.get("views", [])) != 6
            or any(not (folder / v["path"]).is_file() for v in cached.get("views", []))):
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


def field_evidence(folder, item, mode, image, prefix, relation):
    summary = views_for(folder, item, mode)
    views = summary["views"]
    if len(views) != 6 or {v["view"] for v in views} != {"+X", "-X", "+Y", "-Y", "+Z", "-Z"}:
        raise UserError("결과 해석에 필요한 6방향 등치도를 확인해 주세요.", 409)
    if summary["field"] != item["name"] or summary["mode"] != mode:
        raise UserError("결과 설명과 등치도의 필드가 일치하지 않습니다.", 500)
    if (summary["min"], summary["max"]) != (image["min"], image["max"]):
        raise UserError("결과 설명의 수치 범위가 등치도와 일치하지 않습니다. 등치도를 다시 생성해 주세요.", 409)
    return {
        "field": item["name"], "mode": mode, "image": prefix + image["path"],
        "quantity": item.get("quantity"), "shape": item["shape"], "shown_quantity": describe_mode(item, mode),
        "derived_field": relation, "association": summary["association"],
        "summary": {k: summary[k] for k in ("points", "min", "max", "mean", "min_location",
                    "max_location", "surface_min", "surface_max", "bounds_min", "bounds_max",
                    "coordinate_unit", "value_unit")},
        "source": prefix + "results/" + summary["source_file"], "regions": summary["regions"],
        "views": [{**v, "path": prefix + v["path"]} for v in views],
        "colormap": summary["colormap"], "color_range": summary["color_range"],
    }


def six_view_panel(folder, views):
    # Keep the camera label embedded in its tile when the images are combined.
    panel = Image.new("RGB", (1500, 780), "white")
    draw = ImageDraw.Draw(panel)
    for i, view in enumerate(views):
        x, y = (i % 3) * 500, (i // 3) * 390
        with Image.open(folder / view["path"]) as snapshot:
            tile = ImageOps.contain(snapshot.convert("RGB"), (500, 360))
        panel.paste(tile, (x + (500 - tile.width) // 2, y + 28))
        draw.text((x + 12, y + 3), view["view"], fill="black", font_size=22)
    output = BytesIO()
    panel.save(output, format="PNG")
    return base64.b64encode(output.getvalue()).decode()


def combined_analysis(host, cards, context, folder, language, execution, fields, model):
    payload = {
        "language": language, "initial_request": context.get("initial_request"),
        "formulation": cards["weak_form"]["formulation"], "governing_equations": context.get("governing_equations"),
        "parameters": {k: cards["weak_form"].get(k) for k in
                       ("constitutive_parameters", "source_parameters", "boundary_parameters")},
        "boundary_conditions": cards["boundary_conditions"], "execution": execution,
        "function_space": cards["function_space"], "geometry": "undeformed",
        "mean_definition": "unweighted arithmetic mean over the stored samples for each field",
        "fields": [{k: v for k, v in field.items() if k not in ("views", "image", "source")} for field in fields],
    }
    content = [{"type": "text", "text": json.dumps(payload, ensure_ascii=False)}]
    for field in fields:
        panel = six_view_panel(folder, field["views"])
        content.extend([
            {"type": "text", "text": f'{field["field"]} ({field["mode"]}), labeled camera views'},
            {"type": "image_url", "image_url": {"url": "data:image/png;base64," + panel}},
        ])
    return explain(host, Result, "result_prompt.txt", content, language, model=model)
