"""Reuse cached results across debug settings.

Run with python -m examples.corpus.prefect.cache_excludes_debug
"""

from xstate import state
from xstate import transition as go

from ..case import Case
from ._helpers import _flow


def _cached_add(scope, enq):
    x = scope.event["x"]
    if str(x) in scope.context["cache"]:
        return go("Cached", context={"value": scope.context["cache"][str(x)]})
    return go("Running", context={"x": x})


machine = _flow(
    "ready",
    {
        "ready": state(on={"call": _cached_add}),
        "Running": state(
            on={
                "computed": lambda s, enq: go(
                    "Completed",
                    context={
                        "cache": {str(s.context["x"]): s.context["x"] + 1},
                        "value": s.context["x"] + 1,
                    },
                )
            }
        ),
        "Completed": state(on={"call": _cached_add}),
        "Cached": state(on={"call": _cached_add}),
    },
    cache={},
)

cases = (
    Case(
        "cache-excludes-debug",
        "Reuse cached results across debug settings",
        "https://github.com/PrefectHQ/prefect/blob/d205e38bcb0603b0e3e78f6da060bacfd5d2aace/docs/v3/how-to-guides/workflows/cache-workflow-steps.mdx#L78-L99",
        "The cache key includes x and excludes the debug flag. Context holds one cached result for this trace.",
        machine,
        [
            ({"type": "call", "x": 1}, "Running"),
            ("computed", "Completed", {"value": 2}),
            ({"type": "call", "x": 1, "debug": True}, "Cached", {"value": 2}),
            ({"type": "call", "x": 1, "debug": False}, "Cached"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
