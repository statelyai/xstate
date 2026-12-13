"""Automatic completion at three.

Run with python -m examples.corpus.python_statemachine.auto_counter
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import FINAL

machine = Machine(
    {
        "initial": "counting",
        "context": {"count": 0},
        "states": {
            "counting": state(
                on={
                    "increment": lambda scope, enq: transition(
                        context={"count": scope.context["count"] + 1}
                    )
                },
                always=lambda scope, enq: (
                    transition("done") if scope.context["count"] >= 3 else None
                ),
            ),
            "done": FINAL,
        },
    }
)

cases = (
    Case(
        "auto-counter",
        "Automatic completion at three",
        "https://github.com/fgmacedo/python-statemachine/blob/ec5d8173f740b37941818df13727db9d64ef498d/README.md#L260-L283",
        "Each internal increment updates context. The eventless transition sees the updated count in the same step.",
        machine,
        [
            ("increment", "counting", {"count": 1}),
            ("increment", "counting", {"count": 2}),
            ("increment", "done", {"count": 3}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
