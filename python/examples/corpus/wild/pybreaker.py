"""PyBreaker recovery threshold.

Run with python -m examples.corpus.wild.pybreaker
"""

from xstate import transition

from ..case import Case
from ._helpers import flow


def probe(scope, enq):
    successes = scope.context["successes"] + 1
    return transition("closed" if successes >= 2 else "half-open", context={"successes": successes})


machine = flow(
    "open",
    {
        "open": {"probeAfterTimeout": "half-open"},
        "half-open": {
            "success": probe,
            "failure": transition("open", context={"successes": 0}),
        },
        "closed": {},
    },
    successes=0,
)

cases = (
    Case(
        "pybreaker",
        "PyBreaker recovery threshold",
        "https://github.com/danielfm/pybreaker/blob/2b0b965fcfc7705ca9a776c614ea6cb3ec3fe783/src/pybreaker/__init__.py#L818-L898",
        "Begin with an open circuit. Require two successful half-open probes and reset the streak on failure.",
        machine,
        [
            ("probeAfterTimeout", "half-open"),
            ("success", "half-open"),
            ("failure", "open"),
            ("probeAfterTimeout", "half-open"),
            ("success", "half-open"),
            ("success", "closed"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
