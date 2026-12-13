"""Bound expansion by solution status and height.

Run with python -m examples.corpus.langgraph.language_tree_search
"""

from xstate import transition as go

from ..case import Case
from ._helpers import _graph


def _build_tree(scope, enq):
    result = scope.event
    return go(
        "END" if result["solved"] or result["height"] > 5 else "expand",
        context={"height": result["height"]},
    )


machine = _graph("start", {"start": {"root": _build_tree}, "expand": {"root": _build_tree}})

cases = (
    Case(
        "language-tree-search",
        "Bound expansion by solution status and height",
        "https://github.com/langchain-ai/langgraph/blob/23961cff61a42b52525f3b20b4094d8d2fba1744/docs/docs/tutorials/lats/lats.ipynb#L686-L713",
        "Both the first candidate and subsequent expansions check the root. The trace supplies height and solution status instead of expanding a live tree.",
        machine,
        [
            ({"type": "root", "solved": False, "height": 1}, "expand"),
            ({"type": "root", "solved": False, "height": 5}, "expand"),
            ({"type": "root", "solved": False, "height": 6}, "END", {"height": 6}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
