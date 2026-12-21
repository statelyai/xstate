"""Keep successes from a mixed batch.

Run with python -m examples.corpus.prefect.partial_batch
"""

from xstate import state
from xstate import transition as go

from ..case import Case
from ._helpers import _flow


def _collect(scope, enq):
    item = scope.event["item"]
    if item not in scope.context["pending"]:
        return None
    pending = [n for n in scope.context["pending"] if n != item]
    bucket = "failed" if item < 0 else "successful"
    return go(
        None if pending else "Completed",
        context={
            "pending": pending,
            bucket: scope.context[bucket] + [item],
        },
    )


machine = _flow(
    "process_data",
    {"process_data": state(on={"settled": _collect}), "Completed": state(type="final")},
    pending=[1, -2, 3, -4, 5],
    failed=[],
    successful=[],
)

cases = (
    Case(
        "partial-batch",
        "Keep successes from a mixed batch",
        "https://github.com/PrefectHQ/prefect/blob/d205e38bcb0603b0e3e78f6da060bacfd5d2aace/docs/v3/how-to-guides/workflows/run-work-concurrently.mdx#L361-L401",
        "Negative inputs fail independently. The batch waits for every outcome and retains identifiers rather than formatted results.",
        machine,
        [
            ({"type": "settled", "item": -2}, "process_data"),
            ({"type": "settled", "item": 1}, "process_data"),
            ({"type": "settled", "item": 3}, "process_data"),
            ({"type": "settled", "item": -4}, "process_data"),
            (
                {"type": "settled", "item": 5},
                "Completed",
                {"failed": [-2, -4], "successful": [1, 3, 5]},
            ),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
