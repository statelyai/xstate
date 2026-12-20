"""Score threshold.

Run with python -m examples.corpus.python_statemachine.score_review
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import FINAL

machine = Machine(
    {
        "initial": "pending",
        "states": {
            "pending": state(
                on={
                    "review": lambda scope, enq: transition(
                        "approved" if scope.event.get("score", 0) >= 70 else "rejected"
                    )
                }
            ),
            "approved": FINAL,
            "rejected": FINAL,
        },
    }
)

cases = (
    Case(
        "score-review",
        "Score threshold",
        "https://github.com/fgmacedo/python-statemachine/blob/ec5d8173f740b37941818df13727db9d64ef498d/README.md#L109-L138",
        "Resolve the ordered approval and fallback branches in one function. A score below 70 follows the rejection path.",
        machine,
        [({"type": "review", "score": 50}, "rejected")],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
