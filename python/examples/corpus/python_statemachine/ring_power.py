"""Cascading threshold checks.

Run with python -m examples.corpus.python_statemachine.ring_power
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import FINAL, threshold

machine = Machine(
    {
        "initial": "resisting",
        "context": {"ring_power": 0},
        "on": {"tick": lambda scope, enq: transition(context={"ring_power": scope.event["power"]})},
        "states": {
            "resisting": state(always=threshold(3, "tempted")),
            "tempted": state(always=threshold(6, "corrupted")),
            "corrupted": state(always=threshold(9, "lost")),
            "lost": FINAL,
        },
    }
)

cases = (
    Case(
        "ring-power",
        "Cascading threshold checks",
        "https://github.com/fgmacedo/python-statemachine/blob/ec5d8173f740b37941818df13727db9d64ef498d/tests/examples/statechart_eventless_machine.py#L31-L57",
        "Carry the new ring power on tick instead of mutating an instance attribute. A single tick can cross multiple thresholds.",
        machine,
        [
            ({"type": "tick", "power": 2}, "resisting"),
            ({"type": "tick", "power": 7}, "corrupted"),
            ({"type": "tick", "power": 9}, "lost"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
