"""Launch a comparison mode or inspect the reference material sent to one stage."""

import argparse
import os
from pathlib import Path
import sys


def launch(mode):
    root = Path(__file__).resolve().parents[1]
    os.environ["MCPSIM_RETRIEVAL_MODE"] = mode
    sys.path[:0] = [str(root), str(root / "1_HITL"), str(root / "2_KG")]
    if sys.argv[1:2] == ["context"]:
        from codegen.cards import templates
        from codegen.runner import procedure
        from knowledge_graph.retrieval import GraphRetriever

        prompts = templates()
        parser = argparse.ArgumentParser(description="Print the exact API context for one stage.")
        parser.add_argument("stage", choices=list(prompts))
        args = parser.parse_args(sys.argv[2:])
        context = GraphRetriever.load().retrieve(procedure(prompts[args.stage])).text
        sys.stdout.write(context)
        return

    from main import main
    main()
