"""Collect tool evidence before solving.

Run with python -m examples.corpus.langgraph.rewoo
"""

from xstate import transition as go

from ..case import Case
from ._helpers import _graph, _save


def _record_result(scope, enq):
    results = [*scope.context["results"], scope.event["result"]]
    return go(
        "solve" if len(results) == scope.context["steps"] else "tool", context={"results": results}
    )


machine = _graph(
    "plan",
    {
        "plan": {"planned": _save("steps", "tool")},
        "tool": {"evidence": _record_result},
        "solve": {"answer": "END"},
    },
    results=[],
)

cases = (
    Case(
        "rewoo",
        "Collect tool evidence before solving",
        "https://github.com/langchain-ai/langgraph/blob/23961cff61a42b52525f3b20b4094d8d2fba1744/docs/docs/tutorials/rewoo/rewoo.ipynb#L360-L421",
        "ReWOO plans once, then processes tasks until none remain. An ordered result list replaces the notebook's evidence substitutions.",
        machine,
        [
            ({"type": "planned", "value": 2}, "tool"),
            ({"type": "evidence", "result": "first"}, "tool"),
            ({"type": "evidence", "result": "second"}, "solve", {"results": ["first", "second"]}),
            ("answer", "END"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
