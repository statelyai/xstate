"""Detect a missed ground-floor deadline.

Run with python -m examples.corpus.sismic.return_deadline
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import after, arrive, count_floor, depart, movement, up

machine = Machine(
    {
        "context": {"floor": 0},
        "initial": "active",
        "states": {
            "active": state(
                type="parallel",
                states={
                    "guess floor": state(on={"state entered": count_floor}),
                    "check timeout": state(
                        initial="standing",
                        states={
                            "standing": state(
                                on={"state entered": movement},
                                after={
                                    12000: lambda s, enq: (
                                        transition("timeout") if s.context["floor"] else None
                                    )
                                },
                            ),
                            "moving": state(on={"state exited": movement}),
                            "timeout": state(type="final"),
                        },
                    ),
                },
            )
        },
    }
)


def watch(status):
    return {"active": {"guess floor": {}, "check timeout": status}}


cases = (
    Case(
        "return-deadline",
        "Detect a missed ground-floor deadline",
        "https://github.com/AlexandreDecan/sismic/blob/f429973ef3e98d064167762d40195345c677bbf4/docs/examples/elevator/tester_elevator_moves_after_10s.yaml#L3-L34",
        "One region estimates the floor while the other checks the twelve-second deadline. The trace supplies monitor events directly.",
        machine,
        [
            (depart, watch("moving")),
            (up, watch("moving"), {"floor": 1}),
            (arrive, watch("standing")),
            (after("active.check timeout.standing", 12000), watch("timeout")),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
