"""Door lifecycle.

Run with python -m examples.corpus.transitions.building_door
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "Locked",
        "states": {
            "Locked": state(on={"unlock": transition("Unlocked")}),
            "Unlocked": state(on={"open": transition("Open"), "lock": transition("Locked")}),
            "Open": state(on={"close": transition("Unlocked")}),
        },
    }
)

cases = (
    Case(
        "building-door",
        "Door lifecycle",
        "https://github.com/pytransitions/transitions-gui/blob/8cbb247d30ae0e8858eaaa3a91cb149922912860/examples/multiple.py#L61-L79",
        "The official GUI example applies one machine to several buildings. This trace follows a single door through a complete cycle.",
        machine,
        [("unlock", "Unlocked"), ("open", "Open"), ("close", "Unlocked"), ("lock", "Locked")],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
