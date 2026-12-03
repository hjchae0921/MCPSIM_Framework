"""Read-only topology and deterministic layout for the web graph viewer."""

from functools import lru_cache
import hashlib
import json

import numpy as np
from scipy.spatial import cKDTree

from .retrieval import ASSETS


def layout(names, edges):
    # Start related APIs near one another, then relax links and close neighbors.
    rng = np.random.default_rng(42)
    anchors = []
    for name in names:
        parts = name.removeprefix("module:").removeprefix("type:").split("::")[0].split(".")
        package = parts[0]
        group = ".".join(parts[:2])
        angle = ({"dolfinx": 0.8, "ufl": 3.5, "basix": 5.3}.get(package, 2.0)
                 + int.from_bytes(hashlib.sha256(group.encode()).digest()[:2], "big") / 65535 - .5)
        anchors.append([np.cos(angle)*.6, np.sin(angle)*.4])
    anchors = np.asarray(anchors)
    points = anchors + rng.normal(0, .17, anchors.shape)
    source, target = np.asarray(edges, dtype=int).reshape(-1, 2).T
    degree = np.bincount(np.r_[source, target], minlength=len(points)).clip(1)
    for i in range(110):
        delta = points[target] - points[source]
        forces = (anchors - points) * .008
        spring = delta * .12
        np.add.at(forces, source, spring / degree[source, None])
        np.add.at(forces, target, -spring / degree[target, None])
        left, right = cKDTree(points).query_pairs(.09, output_type="ndarray").T
        offset = points[left] - points[right]
        length = np.linalg.norm(offset, axis=1).clip(.0001)
        repulsion = offset * ((.09-length) * .017 / length**1.5)[:, None]
        np.add.at(forces, left, repulsion)
        np.add.at(forces, right, -repulsion)
        points += forces.clip(-.04, .04) * (1 - .65*i/110)
    points -= points.min(axis=0)
    return (points / points.max(axis=0).clip(.0001)).round(5).tolist()


@lru_cache(maxsize=2)
def _graph(graph_bytes, names_bytes):
    graph = json.loads(graph_bytes)
    names = {v: k for k, v in json.loads(names_bytes).items()}
    nodes = graph["nodes"]
    ids = {n["id"]: i for i, n in enumerate(nodes)}
    labels = [names.get(n["id"], n.get("name", n["id"])) for n in nodes]
    edges = [[ids[e["src"]], ids[e["dst"]]] for e in graph["edges"]]
    positions = layout(labels, edges)
    return {
        "nodes": [[n["id"], label, n["kind"], *pos] for n, label, pos in zip(nodes, labels, positions)],
        "edges": [[a, b, edge["kind"]] for (a, b), edge in zip(edges, graph["edges"])],
    }


def graph_for_digest(digest):
    for folder in (ASSETS, ASSETS / "legacy"):
        graph_path = folder / "api_graph.json"
        if not graph_path.is_file():
            continue
        content = graph_path.read_bytes()
        if hashlib.sha256(content).hexdigest() == digest:
            return _graph(content, (folder / "api_names.json").read_bytes())
    return None
