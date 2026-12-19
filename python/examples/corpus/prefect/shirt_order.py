"""Pause again after invalid input.

Run with python -m examples.corpus.prefect.shirt_order
"""

from xstate import state
from xstate import transition as go

from ..case import Case
from ._helpers import _flow


def _shirt(scope, enq):
    size, color = scope.event["size"], scope.event["color"]
    if (
        size not in ("small", "medium", "large", "xlarge")
        or color not in ("red", "green", "black")
        or (size, color) == ("small", "green")
    ):
        return go(context={"errors": scope.context["errors"] + 1})
    return go("Completed", context={"size": size, "color": color})


machine = _flow(
    "Paused",
    {"Paused": state(on={"order": _shirt}), "Completed": state(type="final")},
    errors=0,
)

cases = (
    Case(
        "shirt-order",
        "Pause again after invalid input",
        "https://github.com/PrefectHQ/prefect/blob/d205e38bcb0603b0e3e78f6da060bacfd5d2aace/docs/v3/advanced/interactive.mdx#L303-L330",
        "A small green shirt is unavailable. The flow requests another selection after validation fails.",
        machine,
        [
            ({"type": "order", "size": "small", "color": "green"}, "Paused", {"errors": 1}),
            (
                {"type": "order", "size": "medium", "color": "green"},
                "Completed",
                {"size": "medium", "color": "green"},
            ),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
