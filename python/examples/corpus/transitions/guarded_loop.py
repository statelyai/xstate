"""Guard the last edge of a cycle.

Run with python -m examples.corpus.transitions.guarded_loop
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "beginning",
        "states": {
            "beginning": state(on={"next_state": transition("middle")}),
            "middle": state(on={"next_state": transition("end")}),
            "end": state(
                on={
                    "next_state": lambda scope, enq: (
                        transition("beginning") if scope.event.get("blocker") else None
                    )
                }
            ),
        },
    }
)

cases = (
    Case(
        "guarded-loop",
        "Guard the last edge of a cycle",
        "https://github.com/pytransitions/transitions/blob/bd42b38f3627e6bca7274fb4d9af2e105f75da7c/tests/test_core.py#L1069-L1084",
        "The upstream ordered transition test changes a property at the end of the sequence. Supply the property on the event.",
        machine,
        [
            ("next_state", "middle"),
            ("next_state", "end"),
            ("next_state", "end"),
            ({"type": "next_state", "blocker": True}, "beginning"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
