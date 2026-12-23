"""Circuit breaker failure threshold.

Run with python -m examples.corpus.wild.circuitbreaker
"""

from xstate import transition

from ..case import Case
from ._helpers import flow


def observe(scope, enq):
    failures = scope.context["failures"] + 1
    return transition("open" if failures >= 2 else "closed", context={"failures": failures})


machine = flow(
    "closed",
    {
        "closed": {"failure": observe, "success": transition(context={"failures": 0})},
        "open": {"elapsed": "half_open"},
        "half_open": {
            "failure": observe,
            "success": transition("closed", context={"failures": 0}),
        },
    },
    failures=0,
)

cases = (
    Case(
        "circuitbreaker",
        "Circuit breaker failure threshold",
        "https://github.com/fabfuel/circuitbreaker/blob/2593c9a619dfa167e5aebc526a425768b80a2367/circuitbreaker.py#L218-L253",
        "Set the threshold to two consecutive failures. A clock event stands in for checking the recovery deadline.",
        machine,
        [
            ("failure", "closed"),
            ("success", "closed", {"failures": 0}),
            ("failure", "closed"),
            ("failure", "open"),
            ("elapsed", "half_open"),
            ("success", "closed", {"failures": 0}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
