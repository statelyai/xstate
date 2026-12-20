"""Reject heating with an open door.

Run with python -m examples.corpus.sismic.heating_start
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "door is closed",
        "states": {
            "door is closed": state(on={"door_opened": transition("door is opened")}),
            "door is opened": state(
                on={
                    "door_closed": transition("door is closed"),
                    "heating_on": transition("failure"),
                }
            ),
            "failure": state(type="final"),
        },
    }
)


cases = (
    Case(
        "heating-start",
        "Reject heating with an open door",
        "https://github.com/AlexandreDecan/sismic/blob/f429973ef3e98d064167762d40195345c677bbf4/docs/examples/microwave/heating_on_property.yaml#L5-L21",
        "Use the observed event names directly in place of Sismic event envelopes. This trace intentionally violates the property.",
        machine,
        [
            ("door_opened", "door is opened"),
            ("door_closed", "door is closed"),
            ("door_opened", "door is opened"),
            ("heating_on", "failure"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
