"""Render persisted finite-element unknowns to standalone coolwarm PNG figures.

Fields come from the coder's VTK files (``source: vtk_output``); runs saved before the VTK
postprocess keep their NPZ arrays. The overview image under the report and the six report views
use the same field, the same scalar mode from ``field_modes`` and the same colour range.
"""

import argparse
import json
from math import prod
from pathlib import Path
import re
import logging

import numpy as np

from codegen.results import field_modes, write_manifest

# Camera direction of each report view: "+X" means the camera sits on the +X side.
VIEWS = {
    "+X": ((1, 0, 0), (0, 0, 1)),
    "-X": ((-1, 0, 0), (0, 0, 1)),
    "+Y": ((0, 1, 0), (0, 0, 1)),
    "-Y": ((0, -1, 0), (0, 0, 1)),
    "+Z": ((0, 0, 1), (0, 1, 0)),
    "-Z": ((0, 0, -1), (0, 1, 0)),
}


def load_field(folder, item):
    """Return (grid, association, values[n, components]) for one manifest field."""
    import pyvista as pv

    grids, association, parts = [], None, []
    for filename in item["files"]:
        file = (folder / filename).resolve()
        if not file.is_relative_to(folder.resolve()):
            raise ValueError("Invalid result data path.")
        if file.suffix == ".vtu":
            grid = pv.read(file)
            association = item.get("association", "point")
            arrays = grid.point_data if association == "point" else grid.cell_data
            values = np.asarray(arrays[item["array"]])
        else:
            with np.load(file, allow_pickle=False) as data:
                grid = pv.UnstructuredGrid(data["topology"], data["cell_types"], data["points"])
                association = str(data["association"])
                values = data["values"]
        parts.append(np.asarray(values).reshape(len(values), -1))
        grids.append(grid)
    grid = grids[0] if len(grids) == 1 else grids[0].merge(grids[1:], merge_points=False)
    return grid, association, np.concatenate(parts)


def attach_modes(grid, association, values, shape):
    attributes = grid.point_data if association == "point" else grid.cell_data
    modes = field_modes(values, shape)
    for mode, _, data in modes:
        attributes[mode] = data
    return modes


def limits_of(data):
    low, high = float(np.min(data)), float(np.max(data))
    if low == high:
        delta = max(abs(low), 1.0) * 1e-6
        return low, high, (low - delta, high + delta)
    return low, high, (low, high)


def title_of(item, index):
    return item["name"] if re.fullmatch(r"[\x20-\x7E]+", item["name"]) else f"Field {index + 1}"


def plot(surface, mode, label, association, limits, item, title, path, view=None, size=(1400, 900)):
    import pyvista as pv

    plotter = pv.Plotter(off_screen=True, window_size=size)
    try:
        plotter.set_background("white")
        plotter.add_text(title + " - " + label + (f"  [{view}]" if view else ""),
                         font_size=15, color="#263750")
        actor = plotter.add_mesh(
            surface,
            scalars=mode,
            preference=association,
            cmap="coolwarm",
            clim=limits,
            lighting=True,
            ambient=0.72,
            diffuse=0.28,
            specular=0,
            show_edges=True,
            edge_color="#354254",
            edge_opacity=0.30,
            line_width=1,
            interpolate_before_map=association == "point",
            scalar_bar_args={
                "title": label + ((" (" + item["unit"] + ")") if item.get("unit") else " (solver values)"),
                "fmt": "%.4g",
                "color": "#263750",
                "vertical": False,
                "position_x": 0.2,
                "width": 0.6,
            },
        )
        plotter.add_axes()
        if view is None:
            plotter.camera_position = "iso"
        else:
            direction, up = VIEWS[view]
            center = np.asarray(surface.center)
            distance = 4 * max(surface.length, 1e-12)
            plotter.camera_position = [tuple(center + distance * np.asarray(direction)),
                                       tuple(center), up]
        plotter.enable_parallel_projection()
        plotter.reset_camera()
        plotter.screenshot(str(path))
        if view is None:
            # The print figure keeps its title, axes and scale. In the interactive
            # view the page supplies the scale, independent of the camera.
            plotter.remove_scalar_bar()
            plotter.hide_axes()
            # vtk.js supports opacity on line actors, but not VTK's edge opacity.
            actor.prop.show_edges = False
            plotter.add_mesh(surface.extract_all_edges(), color="#354254",
                             opacity=0.30, line_width=1, lighting=False, scalars=None,
                             show_scalar_bar=False)
            scene = path.with_suffix(".vtksz")
            try:
                plotter.trame.export_vtksz(scene)
            except Exception:
                logging.exception("Could not export interactive scene %s", scene)
            else:
                return scene.name
    finally:
        plotter.close()


def render(run_dir):
    folder = Path(run_dir) / "results"
    path = folder / "manifest.json"
    if not path.is_file():
        write_manifest(
            folder,
            {"status": "failed", "error": "There is no saved unknown field data.", "fields": []},
        )
        return
    report = json.loads(path.read_text())
    try:
        import pyvista  # noqa: F401
    except ImportError:
        report.update(
            status="failed",
            error="Please install pyvista and matplotlib in the execution environment.",
        )
        write_manifest(folder, report)
        return
    report["status"] = "rendering"
    write_manifest(folder, report)
    for i, item in enumerate(report["fields"]):
        if not item.get("files"):
            continue
        try:
            grid, association, values = load_field(folder, item)
            modes = attach_modes(grid, association, values, item["shape"])
            surface = grid.extract_surface(algorithm="dataset_surface")
            images = []
            for mode, label, data in modes:
                if report.get("source") == "derived_vtu" and mode.startswith("component_"):
                    continue
                low, high, limits = limits_of(data)
                filename = f"field_{i}_{mode}.png"
                scene = plot(surface, mode, label, association, limits, item, title_of(item, i),
                             folder / filename)
                images.append({"mode": mode, "label": label, "path": "results/" + filename,
                               "range": list(limits), "min": low, "max": high})
                if scene:
                    images[-1]["scene"] = "results/" + scene
            item.update(status="succeeded", images=images)
            item.pop("error", None)
        except Exception as error:
            item.update(status="failed", error=str(error))
        write_manifest(folder, report)
    count = sum(f["status"] == "succeeded" for f in report["fields"])
    report["status"] = (
        "succeeded"
        if count and count == len(report["fields"])
        else "partial" if count else "failed"
    )
    write_manifest(folder, report)


def region_statistics(mesh_path, points, data):
    """Per physical group: where it lies and the shown quantity on its mesh nodes."""
    import gmsh
    from scipy.spatial import cKDTree

    tree = cKDTree(points)
    scale = float(np.ptp(points, axis=0).max()) or 1.0
    rows = []
    gmsh.initialize(["-nt", "1"])
    try:
        gmsh.option.setNumber("General.Terminal", 0)
        gmsh.open(str(mesh_path))
        for dim, tag in gmsh.model.getPhysicalGroups():
            name = gmsh.model.getPhysicalName(dim, tag) or f"tag {tag}"
            _, coords = gmsh.model.mesh.getNodesForPhysicalGroup(dim, tag)
            coords = np.asarray(coords).reshape(-1, 3)
            if not len(coords):
                continue
            distance, index = tree.query(coords)
            tolerance = 1e-6 * scale
            # A complete, unique coordinate mapping is needed for regional statistics.
            # Discontinuous fields can have different values at coincident points.
            if (np.any(distance > tolerance) or
                    np.any(tree.query(coords, k=2)[0][:, 1] <= tolerance)):
                continue
            if not len(index):
                continue
            values = data[index]
            rows.append({
                "region": name,
                "dimension": int(dim),
                "tag": int(tag),
                "centroid": np.round(coords.mean(axis=0), 6).tolist(),
                "bounds_min": np.round(coords.min(axis=0), 6).tolist(),
                "bounds_max": np.round(coords.max(axis=0), 6).tolist(),
                "min": float(values.min()),
                "max": float(values.max()),
                "mean": float(values.mean()),
                "matched_nodes": int(len(index)),
            })
    finally:
        gmsh.finalize()
    return rows


def render_views(run_dir, name, mode):
    """Six views and statistics of one field and mode for the report's result explanation."""
    run_dir = Path(run_dir)
    folder = run_dir / "results"
    report = json.loads((folder / "manifest.json").read_text())
    index, item = next((i, f) for i, f in enumerate(report["fields"]) if f["name"] == name)
    grid, association, values = load_field(folder, item)
    modes = {m: (label, data) for m, label, data in attach_modes(grid, association, values,
                                                                  item["shape"])}
    label, data = modes[mode]
    low, high, limits = limits_of(data)
    surface = grid.extract_surface(algorithm="dataset_surface")
    surface_data = np.asarray((surface.point_data if association == "point" else
                               surface.cell_data)[mode])
    out = folder / "report" / f"field_{index}_{mode}"
    out.mkdir(parents=True, exist_ok=True)
    views = []
    for view in VIEWS:
        filename = f"view_{view.replace('+', 'p').replace('-', 'm')}.png"
        plot(surface, mode, label, association, limits, item, title_of(item, index),
             out / filename, view=view, size=(900, 650))
        views.append({"view": view, "path": str((out / filename).relative_to(run_dir))})
    points = np.asarray(grid.points if association == "point" else grid.cell_centers().points)
    mesh = run_dir / "input/mesh.msh"
    summary = {
        "field": name,
        "quantity": item.get("quantity"),
        "shape": item["shape"],
        "mode": mode,
        "label": label,
        "source_file": item["files"][0],
        "association": association,
        "array": item.get("array"),
        "colormap": report.get("colormap", "coolwarm"),
        "color_range": [limits[0], limits[1]],
        "coordinate_unit": report.get("coordinate_unit"),
        "value_unit": item.get("unit"),
        "points": int(len(data)),
        "min": low,
        "max": high,
        "mean": float(np.mean(data)),
        "min_location": np.round(points[int(np.argmin(data))], 6).tolist(),
        "max_location": np.round(points[int(np.argmax(data))], 6).tolist(),
        "surface_min": float(surface_data.min()),
        "surface_max": float(surface_data.max()),
        "bounds_min": np.round(points.min(axis=0), 6).tolist(),
        "bounds_max": np.round(points.max(axis=0), 6).tolist(),
        "regions": region_statistics(mesh, points, data) if mesh.is_file() and association == "point"
        else [],
        "views": views,
    }
    (out / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n")
    return summary


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-dir", type=Path, required=True)
    parser.add_argument("--views", nargs=2, metavar=("FIELD", "MODE"),
                        help="Render the six report views of one field and mode.")
    arguments = parser.parse_args()
    if arguments.views:
        render_views(arguments.run_dir, *arguments.views)
    else:
        render(arguments.run_dir)
