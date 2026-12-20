"""Review retention candidates.

Run with python -m examples.corpus.prefect.cleanup_approval
"""

from xstate import state
from xstate import transition as go

from ..case import Case
from ._helpers import _flow


def _cleanup(scope, enq):
    count = scope.event["count"]
    if not count:
        return go("no_action")
    return go("human" if scope.event["human"] else "ai", context={"count": count})


machine = _flow(
    "query",
    {
        "query": state(on={"found": _cleanup}),
        **{
            review: state(
                on={
                    "reject": go("rejected"),
                    "approve": lambda s, enq: go("dry_run" if s.event["dry_run"] else "delete"),
                }
            )
            for review in ("human", "ai")
        },
        "delete": state(on={"batch.finished": go("completed")}),
        **{name: state(type="final") for name in ("completed", "rejected", "dry_run", "no_action")},
    },
)

cases = (
    Case(
        "cleanup-approval",
        "Review retention candidates",
        "https://github.com/PrefectHQ/prefect/blob/d205e38bcb0603b0e3e78f6da060bacfd5d2aace/examples/ai_database_cleanup_with_approval.py#L195-L260",
        "Empty queries stop early. Approval can come from a person or a model. A dry run records the count without deleting any data.",
        machine,
        [
            ({"type": "found", "count": 8, "human": True}, "human"),
            ({"type": "approve", "dry_run": True}, "dry_run", {"count": 8}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
