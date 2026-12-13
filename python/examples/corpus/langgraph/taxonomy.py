"""Revise a taxonomy across minibatches.

Run with python -m examples.corpus.langgraph.taxonomy
"""

from xstate import transition as go

from ..case import Case
from ._helpers import _graph, _save


def _revise(scope, enq):
    revisions = scope.context["revisions"] + 1
    return go(
        "review_taxonomy" if revisions >= scope.context["batches"] else "update_taxonomy",
        context={"revisions": revisions},
    )


machine = _graph(
    "summarize",
    {
        "summarize": {"summaries": "get_minibatches"},
        "get_minibatches": {"split": _save("batches", "generate_taxonomy")},
        "generate_taxonomy": {"generated": go("update_taxonomy", context={"revisions": 1})},
        "update_taxonomy": {"updated": _revise},
        "review_taxonomy": {"reviewed": "END"},
    },
)

cases = (
    Case(
        "taxonomy",
        "Revise a taxonomy across minibatches",
        "https://github.com/langchain-ai/langgraph/blob/23961cff61a42b52525f3b20b4094d8d2fba1744/docs/docs/tutorials/tnt-llm/tnt-llm.ipynb#L495-L521",
        "The initial taxonomy contributes one cluster revision. The reviewer starts once revisions cover the minibatches. Context keeps counts instead of documents.",
        machine,
        [
            ("summaries", "get_minibatches"),
            ({"type": "split", "value": 3}, "generate_taxonomy"),
            ("generated", "update_taxonomy"),
            ("updated", "update_taxonomy", {"revisions": 2}),
            ("updated", "review_taxonomy", {"revisions": 3}),
            ("reviewed", "END"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
