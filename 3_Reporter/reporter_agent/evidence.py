"""Read one archived run. No generated code is executed to prepare a report."""
import ast
import hashlib
import json
import re

from boundary_condition_agent.mesh import read_mesh


def literal(node, names):
    if isinstance(node, ast.Name):
        return names.get(node.id)
    try:
        return ast.literal_eval(node)
    except (ValueError, TypeError, SyntaxError):
        return None


def implementation(source):
    """Only label unambiguous literals in the archived code, never runtime observations."""
    names, constants, options, elements = {}, {}, [], []
    for node in ast.parse(source).body:
        call = getattr(node, "value", None)
        target = node.targets[0] if isinstance(node, ast.Assign) and len(node.targets) == 1 else None
        if isinstance(target, ast.Name):
            names[target.id] = literal(call, names)
        if not isinstance(call, ast.Call):
            continue
        name = ast.unparse(call.func).split(".")[-1]
        if name == "Constant" and isinstance(target, ast.Name) and len(call.args) >= 2:
            constants[target.id] = literal(call.args[1], names)
        if name in {"LinearProblem", "NonlinearProblem"}:
            for kw in call.keywords:
                if kw.arg == "petsc_options":
                    value = literal(kw.value, names)
                    if isinstance(value, dict):
                        options.append(value)
        if name == "element" and len(call.args) >= 3:
            elements.append([literal(call.args[0], names), literal(call.args[2], names)])
    return constants, options, elements


def equations(weak):
    form = weak["formulation"]
    rows = form.get("weak_form") or []
    result = dict(governing=[], boundary=[], kinematics=form.get("kinematics") or [],
                  constitutive=[], boundary_card=[], unclassified=[], weak=[])
    for expression in form.get("constitutive") or []:
        if r"\Gamma" not in expression:
            result["constitutive"].append(expression)
            continue
        # Preserve the complete original string, including mixed-role expressions.
        clauses = re.split(r",\s*\\q?quad\s*", expression)
        key = "boundary_card" if all(r"\Gamma" in part for part in clauses) else "unclassified"
        result[key].append(expression)
    for row in rows:
        for key in ("bilinear_form", "linear_form", "residual", "jacobian"):
            if row.get(key):
                result["weak"].append(row[key])
    # Reviewed steady Fourier template: require the exact supported formulation,
    # signs, quantities and symbols. A problem name alone cannot select a template.
    supported_bilinear = r"a_T(T,v)=\int_{\Omega} k\,\nabla T\cdot\nabla v\,d\Omega+\int_{\Gamma_R} h\,T\,v\,d\Gamma"
    supported_linear = r"L_T(v)=\int_{\Omega} s\,v\,d\Omega-\int_{\Gamma_q} \bar{q}_n\,v\,d\Gamma+\int_{\Gamma_R} h\,T_\infty\,v\,d\Gamma"
    if (weak["problem"].get("type") == "steady_state_heat_transfer"
            and weak["problem"].get("time_type") == "steady"
            and weak["problem"].get("linearity") == "linear"
            and len(rows) == 1 and rows[0].get("unknown") == "T"
            and r"\mathbf{q}=-k\nabla T" in result["constitutive"]
            and rows[0].get("linear_form") == supported_linear
            and rows[0].get("bilinear_form") == supported_bilinear):
        result["governing"] = [r"\nabla\cdot\mathbf{q}=s"]
        params = {r["name"] for r in weak.get("boundary_parameters", [])}
        if "prescribed_outward_heat_flux" in params:
            result["boundary"].append(r"\mathbf q\cdot\mathbf n=\bar q_n\quad\text{on }\Gamma_q")
        if {"ambient_temperature", "heat_transfer_coefficient"} <= params:
            result["boundary"].append(r"\mathbf q\cdot\mathbf n=h(T-T_\infty)\quad\text{on }\Gamma_R")
    return result


def card_parameters(cards, constants):
    weak = cards["weak_form"]
    tables = {}
    for key in ("constitutive_parameters", "source_parameters", "boundary_parameters"):
        definitions = {p["name"]: p for p in weak["formulation"].get(key, [])}
        rows = []
        for p in weak.get(key, []):
            definition = definitions.get(p["name"], {})
            rows.append(dict(name=p["name"], symbol=p.get("symbol", definition.get("symbol")),
                             kind=definition.get("kind"), value=p.get("value"), unit=p.get("unit"),
                             regions=[r["name"] for r in (p.get("regions") or [p.get("region")]) if r],
                             code_value=constants.get(p["name"])))
        tables[key] = rows
    for bc in cards["boundary_conditions"].get("boundary_conditions", []):
        for name, value in (bc.get("parameters") or {}).items():
            rows = tables["boundary_parameters"]
            rows.append(dict(name=bc["field"], symbol=None, kind=bc.get("kind"),
                             components=bc.get("components"), parameter=name,
                             value=value.get("value"), unit=value.get("unit"),
                             regions=[bc["region"]["name"]], code_value=None))
    return tables


def read_evidence(folder, cards):
    code = {}
    for stage in ("1_mesh", "2_function_space", "3_weak_form", "4_boundary_conditions", "5_solve"):
        path = folder / stage / "final.py"
        if path.is_file():
            code[stage] = path.read_text()
    constants, _, _ = implementation(code.get("3_weak_form", ""))
    _, options, _ = implementation(code.get("5_solve", ""))
    _, _, elements = implementation(code.get("2_function_space", ""))
    mesh = cards["mesh"]["mesh"]
    mesh_info = {k: mesh.get(k) for k in ("dim", "coordinate_unit", "regions")}
    archived_mesh = folder / "input/mesh.msh"
    if archived_mesh.exists():
        try:
            summary, _ = read_mesh(archived_mesh, "mesh.msh", report_statistics=True)
            mesh_info.update({k: summary[k] for k in ("cells", "nodes", "bounds", "cell_types")})
        except (ValueError, RuntimeError, OSError):
            pass
    status = json.loads((folder / "status.json").read_text())
    execution = {"stages": [{k: row.get(k) for k in ("name", "status", "attempt")} for row in status["stages"]],
                 "solve_log": {}, "checks": None}
    stage = next((s for s in status["stages"] if s["name"] == "solve"), {})
    for filename in (f"attempt_{stage.get('attempt')}.stdout.txt", f"response_{stage.get('attempt')}.json"):
        path = folder / "5_solve" / filename
        if path.is_file():
            execution["solve_log"][filename] = path.read_text()[-6000:]
    validation = folder / "validation.json"
    if validation.is_file():
        execution["checks"] = json.loads(validation.read_text())
    return {"linearity": cards["weak_form"]["problem"].get("linearity"), "equations": equations(cards["weak_form"]), "parameters": card_parameters(cards, constants),
            "mesh": mesh_info, "spaces": cards["function_space"]["unknowns"], "solver": cards["solve"]["solver"],
            "code_options": options, "code_elements": elements, "execution": execution}, code


def fingerprint(folder):
    files = [folder / n for n in ("input.json", "input/mesh.msh", "report_context.json", "status.json",
                                   "validation.json", "results/manifest.json")]
    files.extend(sorted(folder.glob("[1-5]_*/final.py")))
    files.extend(sorted(folder.glob("5_solve/attempt_*.stdout.txt")))
    files.extend(sorted(folder.glob("5_solve/response_*.json")))
    files.extend(sorted((folder / "results").glob("*.vtu")))
    files.extend(sorted((folder / "results/report").glob("*/summary.json")))
    files.extend(sorted((folder / "results/report").glob("*/view_*.png")))
    record = [(str(f.relative_to(folder)), f.stat().st_size, f.stat().st_mtime_ns) for f in files if f.is_file()]
    return hashlib.sha256(json.dumps(record).encode()).hexdigest()
