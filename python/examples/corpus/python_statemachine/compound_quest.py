"""Compound quest.

Run with python -m examples.corpus.python_statemachine.compound_quest
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import FINAL, chain

machine = Machine(
    {
        "initial": "shire",
        "states": {
            "shire": state(
                initial="bag_end",
                states={
                    "bag_end": state(on={"visit_pub": transition("green_dragon")}),
                    "green_dragon": {},
                },
                on={"depart_shire": transition("wilderness")},
            ),
            "wilderness": state(on={"arrive_rivendell": transition("rivendell")}),
            "rivendell": {
                **chain("council", ("begin_forging", "forging")),
                "onDone": transition("destination"),
            },
            "destination": FINAL,
        },
    }
)

cases = (
    Case(
        "compound-quest",
        "Compound quest",
        "https://github.com/fgmacedo/python-statemachine/blob/ec5d8173f740b37941818df13727db9d64ef498d/tests/examples/statechart_compound_machine.py#L18-L42",
        "Depart from a nested location. Completion of the second compound state advances the parent.",
        machine,
        [
            ("visit_pub", {"shire": "green_dragon"}),
            ("depart_shire", "wilderness"),
            ("arrive_rivendell", {"rivendell": "council"}),
            ("begin_forging", "destination"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
