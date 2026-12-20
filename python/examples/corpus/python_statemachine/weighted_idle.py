"""Weighted idle animations.

Run with python -m examples.corpus.python_statemachine.weighted_idle
"""

from xstate import Machine, state, transition

from ..case import Case


def idle(scope, enq):
    draw = scope.event["draw"]
    if draw < 70:
        return transition("shift_weight")
    return transition("adjust_hair" if draw < 90 else "bang_shield")


machine = Machine(
    {
        "initial": "standing",
        "states": {
            "standing": state(on={"idle": idle}),
            **{
                name: state(on={"finish": transition("standing")})
                for name in ("shift_weight", "adjust_hair", "bang_shield")
            },
        },
    }
)

cases = (
    Case(
        "weighted-idle",
        "Weighted idle animations",
        "https://github.com/fgmacedo/python-statemachine/blob/ec5d8173f740b37941818df13727db9d64ef498d/tests/examples/weighted_idle_machine.py#L19-L41",
        "Supply draws from zero to 99 as event data. This tests the three weight intervals independently of the random generator.",
        machine,
        [
            ({"type": "idle", "draw": 69}, "shift_weight"),
            ("finish", "standing"),
            ({"type": "idle", "draw": 70}, "adjust_hair"),
            ("finish", "standing"),
            ({"type": "idle", "draw": 90}, "bang_shield"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
