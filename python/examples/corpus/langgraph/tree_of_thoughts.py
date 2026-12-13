"""Prune low-scoring candidates.

Run with python -m examples.corpus.langgraph.tree_of_thoughts
"""

from xstate import transition as go

from ..case import Case
from ._helpers import _graph


def _prune(scope, enq):
    depth = scope.context["depth"] + 1
    best = max(scope.event["scores"])
    return go(
        "END" if best >= 0.9 or depth >= 10 else "expand", context={"depth": depth, "best": best}
    )


machine = _graph(
    "expand",
    {
        "expand": {"expanded": "score"},
        "score": {"scored": "prune"},
        "prune": {"ranked": _prune},
    },
    depth=0,
)

cases = (
    Case(
        "tree-of-thoughts",
        "Prune low-scoring candidates",
        "https://github.com/langchain-ai/langgraph/blob/23961cff61a42b52525f3b20b4094d8d2fba1744/docs/docs/tutorials/tot/tot.ipynb#L324-L416",
        "The best score or depth bound stops expansion. A single event supplies each round of ranked scores in place of parallel candidate execution.",
        machine,
        [
            ("expanded", "score"),
            ("scored", "prune"),
            ({"type": "ranked", "scores": [0.6, 0.2]}, "expand", {"depth": 1}),
            ("expanded", "score"),
            ("scored", "prune"),
            ({"type": "ranked", "scores": [0.95, 0.8]}, "END", {"depth": 2, "best": 0.95}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
