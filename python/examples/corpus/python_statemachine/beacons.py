"""Beacon relay before the deadline.

Run with python -m examples.corpus.python_statemachine.beacons
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import FINAL, in_state


def beacons():
    route = [
        "minas_tirith",
        "amon_din",
        "eilenach",
        "nardol",
        "erelas",
        "min_rimmon",
        "calenhad",
        "rohan_reached",
    ]
    keepers = {
        source: state(
            entry=lambda scope, enq: enq.raise_event("light_next"),
            on={"light_next": transition(target)},
        )
        for source, target in zip(route, route[1:])
    }
    keepers["rohan_reached"] = state(type="final", id="signal")
    return Machine(
        {
            "initial": "idle",
            "states": {
                "idle": state(on={"start": transition("quest")}),
                "quest": {
                    "type": "parallel",
                    "states": {
                        "beacons": state(initial=route[0], states=keepers),
                        "siege": state(
                            initial="holding",
                            states={
                                "holding": state(after={5000: transition("fallen")}),
                                "fallen": state(type="final", id="lost"),
                            },
                        ),
                    },
                    "always": [
                        transition("rohan_rides", guard=in_state("signal")),
                        transition("city_falls", guard=in_state("lost")),
                    ],
                },
                "rohan_rides": FINAL,
                "city_falls": FINAL,
            },
        }
    )


machine = beacons()

cases = (
    Case(
        "beacons",
        "Beacon relay before the deadline",
        "https://github.com/fgmacedo/python-statemachine/blob/ec5d8173f740b37941818df13727db9d64ef498d/tests/examples/statechart_delayed_machine.py#L70-L132",
        "Seven raised events advance the beacons before the siege timer fires. This trace checks the winning state, without advancing wall time.",
        machine,
        [("start", "rohan_rides")],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
