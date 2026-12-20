"""Detect an arrival at the seventh floor.

Run with python -m examples.corpus.sismic.forbidden_floor
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import arrive, count_floor, depart, movement, up

machine = Machine(
    {
        "context": {"floor": 0},
        "initial": "standing",
        "states": {
            "standing": state(
                on={"state entered": movement},
                always=lambda s, enq: transition("fail") if s.context["floor"] == 7 else None,
            ),
            "moving": state(on={"state entered": count_floor, "state exited": movement}),
            "fail": state(type="final"),
        },
    }
)


cases = (
    Case(
        "forbidden-floor",
        "Detect an arrival at the seventh floor",
        "https://github.com/AlexandreDecan/sismic/blob/f429973ef3e98d064167762d40195345c677bbf4/docs/examples/elevator/tester_elevator_7th_floor_never_reached.yaml#L3-L27",
        "Drive the property monitor with state entry and exit notifications. Passing floor seven does not fail until the elevator stops there.",
        machine,
        [
            (depart, "moving"),
            *[(up, "moving", {"floor": i}) for i in range(1, 8)],
            (arrive, "fail"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
