"""Generate a numerical expression from the selected relations and evaluate it on VTU cells."""
import ast
import hashlib
import json
import re

import numpy as np
from common.models import completion_options
from common.schema import Record, Text, generation_schema
from pydantic import Field
from codegen.contours import load_field
from codegen.runner import write_json
from codegen.results import write_manifest
from web.host import UserError

MODEL = "z-ai/glm-5.3-flash"
FUNCTIONS = {
    "einsum": np.einsum, "sqrt": np.sqrt, "log": np.log, "abs": np.abs, "stack": np.stack,
    "transpose": np.transpose, "swapaxes": np.swapaxes, "trace": np.trace, "det": np.linalg.det,
    "inv": np.linalg.inv, "norm": np.linalg.norm, "sum": np.sum, "eye": np.eye,
}


class Line(Record):
    name: Text
    expression: Text = Field(description="Executable Python right-hand side only. No assignment, Markdown, TeX, or commentary.")


class Calculation(Record):
    steps: list[Line]
    unit: Text


def compute(code, env):
    """Only arithmetic, indexing and named numerical functions over supplied arrays."""
    allowed = (ast.Expression, ast.BinOp, ast.UnaryOp, ast.Call, ast.Name, ast.Load,
               ast.Subscript, ast.Slice, ast.Tuple, ast.List, ast.Constant, ast.keyword,
               ast.Add, ast.Sub, ast.Mult, ast.MatMult, ast.Div, ast.Pow, ast.USub, ast.UAdd)
    for line in code.steps:
        expression = line.expression.strip()
        # A complete single assignment denotes the same step when its target matches.
        parsed = ast.parse(expression)
        if (len(parsed.body) == 1 and isinstance(parsed.body[0], ast.Assign)
                and len(parsed.body[0].targets) == 1 and isinstance(parsed.body[0].targets[0], ast.Name)
                and parsed.body[0].targets[0].id == line.name):
            expression = ast.unparse(parsed.body[0].value)
        tree = ast.parse(expression, mode="eval")
        if not re.fullmatch("[a-zA-Z][a-zA-Z0-9_]*", line.name) or line.name in env or line.name in FUNCTIONS:
            raise ValueError("Give each intermediate a new identifier.")
        for node in ast.walk(tree):
            if not isinstance(node, allowed):
                raise ValueError("Use only named array operations and arithmetic.")
            if isinstance(node, ast.Call):
                if not isinstance(node.func, ast.Name) or node.func.id not in FUNCTIONS:
                    raise ValueError("Unknown numerical function.")
                if any(kw.arg not in {"axis","axes","axis1","axis2","keepdims"} for kw in node.keywords):
                    raise ValueError("Unsupported numerical keyword.")
            if isinstance(node, ast.Name) and node.id not in env and node.id not in FUNCTIONS:
                raise ValueError("Unknown input: " + node.id)
        env[line.name] = eval(compile(tree, "<field expression>", "eval"),
                              {"__builtins__": {}, **FUNCTIONS}, env)
    return np.asarray(env["result"], dtype=float)


def cell_samples(grid, association, values, dimension):
    """Evaluate each component and its physical gradient at the VTK parametric cell center."""
    from vtkmodules.vtkFiltersGeneral import vtkCellDerivatives
    import pyvista as pv
    if association == "cell":
        return values, None
    gradient = []
    for column in values.T:
        grid.point_data["_input_component"] = column
        grid.set_active_scalars("_input_component", preference="point")
        filter_ = vtkCellDerivatives()
        filter_.SetInputData(grid)
        filter_.SetTensorModeToPassTensors()
        filter_.SetVectorModeToComputeGradient()
        filter_.Update()
        gradient.append(pv.wrap(filter_.GetOutput()).cell_data["ScalarGradient"][:, :dimension].copy())
    # Different orders of the same cell family can have different interpolation weights.
    averages = np.empty((grid.n_cells, values.shape[1]))
    offsets = np.asarray(grid.cell_offsets)
    sizes = np.diff(offsets)
    for kind, count in np.unique(np.column_stack((grid.celltypes,sizes)), axis=0):
        ids = np.flatnonzero((grid.celltypes == kind) & (sizes == count))
        cell = grid.GetCell(int(ids[0]))
        center = [0.0] * 3
        cell.GetParametricCenter(center)
        weights = np.zeros(count)
        cell.InterpolateFunctions(center, weights)
        indices = grid.cell_connectivity[offsets[ids,None] + np.arange(count)]
        averages[ids] = np.einsum('v,nvc->nc',weights,values[indices])
    del grid.point_data["_input_component"]
    return averages, np.stack(gradient, axis=1)


def match_cells(source, target):
    from scipy.spatial import cKDTree
    if len(source) != len(target):
        raise ValueError("VTU fields do not share the same volume mesh.")
    distance, order = cKDTree(source).query(target)
    if distance.max() > max(np.ptp(target,axis=0).max(),1)*1e-8 or len(np.unique(order)) != len(order):
        raise ValueError("Could not uniquely match the cells of the input fields.")
    return order


def material_tags(folder, centers, dimension):
    import meshio
    mesh = meshio.read(folder / "input/mesh.msh")
    points, tags = [], []
    for block, values in zip(mesh.cells, mesh.cell_data.get("gmsh:physical", [])):
        if block.dim == dimension:
            points.extend(mesh.points[block.data].mean(axis=1))
            tags.extend(values)
    if not points:
        raise ValueError("원본 메시에서 재료의 체적 태그를 찾지 못했습니다.")
    return np.asarray(tags)[match_cells(np.asarray(points), centers)]


def inputs(folder, cards, manifest):
    dim = cards["mesh"]["mesh"]["dim"]
    env, reference, centers = {}, None, None
    for field in manifest["fields"]:
        if not all(p.endswith(".vtu") for p in field["files"]) or not field["files"]:
            raise ValueError("파생물리량 계산에 필요한 원본 VTU가 없습니다.")
        grid, assoc, vals = load_field(folder / "results", field)
        shape = tuple(field["shape"])
        # VTK may pad a 2-D vector or tensor with unused 3-D components.
        if len(shape) == 1 and vals.shape[1] == 3 and shape[0] < 3:
            vals = vals[:, :shape[0]]
        if len(shape) == 2 and vals.shape[1] == 9 and shape != (3, 3):
            vals = vals.reshape(-1, 3, 3)[:, :shape[0], :shape[1]].reshape(len(vals), -1)
        samples, grad = cell_samples(grid, assoc, vals, dim)
        xyz = grid.cell_centers().points
        if reference is None:
            reference, centers = grid, xyz
        order = match_cells(xyz, centers)
        env[field["name"]] = samples[order].reshape((len(order),)+shape)
        if grad is not None:
            env["grad_"+field["name"]] = grad[order].reshape((len(order),)+shape+(dim,))
    parameters = cards["weak_form"]["constitutive_parameters"]
    tags = None
    for name in {p["name"] for p in parameters}:
        rows = [p for p in parameters if p["name"] == name]
        value = np.asarray(rows[0]["value"])
        groups = cards["mesh"]["mesh"]["regions"].values()
        domain_tags = {t for r in groups if r["dim"] == dim for t in r["tags"]}
        covered = {t for p in rows for r in p["regions"] for t in r["tags"]}
        if domain_tags <= covered and all(np.array_equal(p["value"], value) for p in rows):
            env[name] = value
        else:
            if tags is None:
                tags = material_tags(folder, centers, dim)
            array = np.full((len(centers),)+value.shape,np.nan)
            for p in rows:
                selected = [t for r in p["regions"] for t in r["tags"]]
                array[np.isin(tags,selected)] = p["value"]
            env[name] = array
    return reference, env


def generate(host, field, env, details, cells, dim, folder):
    prompt = ("Write the NumPy computation for the selected derived field using the supplied equations. "
        "All unknowns and gradients are evaluated per volume cell; gradient axes are component then spatial. "
        "Use exact input names, write a series of new variable names and Python expressions ending in result. "
        "Allowed functions (no np. prefix): "+", ".join(FUNCTIONS)+". Use indexing and broadcasting. "
        "Output one scalar, vector or tensor per cell, retaining the leading cell axis. "
        'Each step is an assignment encoded as two strings: name is the target, expression is ONLY the '
        'executable Python right-hand side. For example {"name":"result","expression":"a * b"}. '
        'Use Python identifiers from inputs verbatim, * for multiplication, ** for powers, no LaTeX. '
        "Return the physical unit in the supplied coordinate/material system. No invented coefficients.")
    payload = {"field":field, "inputs":{k:list(np.shape(v)) for k,v in env.items()}, **details}
    messages = [{"role":"system","content":prompt},{"role":"user","content":json.dumps(payload,ensure_ascii=False)}]
    for attempt in range(3):
        raw = host.client(MODEL).chat.completions.create(model=MODEL, **completion_options(MODEL,2500,"low"),
            messages=messages,response_format={"type":"json_schema","json_schema":{"name":"field_calculation",
            "strict":True,"schema":generation_schema(Calculation.model_json_schema())}}).choices[0].message.content or ""
        write_json(folder / f"{field['name']}_attempt_{attempt+1}.json", {"response":raw})
        try:
            code = Calculation.model_validate_json(raw)
            values = compute(code, env.copy())
            expected = {"scalar":(cells,), "vector":(cells,dim), "tensor":(cells,dim,dim)}[field["kind"]]
            if values.shape != expected or not np.isfinite(values).all():
                raise ValueError(f"Expected finite values with shape {expected}, got {values.shape}.")
            return code, values
        except (TypeError, ValueError, SyntaxError, KeyError, IndexError, ArithmeticError) as error:
            if attempt == 2:
                raise UserError(f"{field['label']} 계산을 완료하지 못했습니다: {error}",422) from error
            messages.extend([{"role":"assistant","content":raw},{"role":"user","content":
                f"Python failed: {error}. Return a complete corrected calculation. Use exact input names, each right-hand side must parse with ast.parse in eval mode."}])


def prepare(host, folder, cards, fields):
    from codegen.contours import render
    manifest = json.loads((folder/"results/manifest.json").read_text())
    sources = [(name,(folder/"results"/name).stat().st_mtime_ns) for item in manifest["fields"] for name in item["files"]]
    token = hashlib.sha256(json.dumps([fields,sources,cards["weak_form"]["constitutive_parameters"],MODEL],
                                      sort_keys=True).encode()).hexdigest()[:20]
    shadow = folder/"results/derived"/token
    results = shadow/"results"
    if (shadow/"ready.json").exists() and (results/"manifest.json").is_file() and (results/"derived.vtu").is_file():
        return shadow
    results.mkdir(parents=True, exist_ok=True)
    grid, env = inputs(folder,cards,manifest)
    mesh = cards["mesh"]["mesh"]
    details = {"unknowns":cards["function_space"]["unknowns"], "coordinate_unit":mesh["coordinate_unit"],
               "material_parameters":cards["weak_form"]["constitutive_parameters"]}
    items = []
    for field in fields:
        code, values = generate(host,field,env,details,grid.n_cells,mesh["dim"],shadow)
        name = field["name"]
        shape = list(values.shape[1:])
        array = values.reshape(grid.n_cells,-1) if shape else values
        grid.cell_data[name] = array
        write_json(shadow/(name+".json"),{"model":MODEL,"field":field,"calculation":code.model_dump()})
        items.append({"name":name,"array":name,"quantity":field["label"],"shape":shape,"association":"cell",
                      "unit":code.unit,"files":["derived.vtu"],"images":[],"status":"exported"})
    grid.save(results/"derived.vtu")
    write_manifest(results, {**manifest, "source":"derived_vtu","fields":items})
    render(shadow)
    finished = json.loads((results/"manifest.json").read_text())
    if finished["status"] != "succeeded":
        raise UserError("파생장 컨투어 생성 실패: "+str([f.get("error") for f in finished["fields"]]), 422)
    write_json(shadow/"ready.json", {"fields":[f["name"] for f in fields]})
    return shadow
