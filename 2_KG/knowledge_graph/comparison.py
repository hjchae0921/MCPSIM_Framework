"""Coder contexts for the two retrieval baselines, using the common stage protocol."""

import os


def selected_mode():
    return os.environ.get("MCPSIM_RETRIEVAL_MODE", "kg")


class ComparisonRetriever:
    def __init__(self, mode):
        if mode not in ("card-only", "rag"):
            raise ValueError(f"Unknown coder retrieval mode: {mode}")
        self.mode = mode

    def retrieve(self, queries, *, client=None):
        from .retrieval import RetrievedGraph

        rankings, text = [], ""
        if self.mode == "rag":
            from RAG_comparison.retrieve import retrieve
            rankings, text = retrieve(queries)

        return RetrievedGraph(
            fragment={"nodes": [], "edges": []}, payload={}, text=text,
            rankings=rankings, original_ids={},
            expansion={"seeds": [], "hop_edges": [], "frontier": [], "definition_edges": []},
        )
