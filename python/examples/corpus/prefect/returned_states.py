"""Propagate a failed task in returned states.

Run with python -m examples.corpus.prefect.returned_states
"""

from xstate import state
from xstate import transition as go

from ..case import Case
from ._helpers import _flow

machine = _flow(
    "first",
    {
        "first": state(
            on={"Failed": go("second", context={"failed": True}), "Completed": go("second")}
        ),
        "second": state(
            on={
                "Failed": go("Failed"),
                "Completed": lambda s, enq: go("Failed" if s.context["failed"] else "Completed"),
            }
        ),
        "Completed": state(type="final"),
        "Failed": state(type="final"),
    },
    failed=False,
)

cases = (
    Case(
        "returned-states",
        "Propagate a failed task in returned states",
        "https://github.com/PrefectHQ/prefect/blob/d205e38bcb0603b0e3e78f6da060bacfd5d2aace/docs/v3/concepts/states.mdx#L214-L231",
        "The flow returns both task states. One failure determines the flow outcome even though the second task completes.",
        machine,
        [("Failed", "second", {"failed": True}), ("Completed", "Failed")],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
