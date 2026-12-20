"""Check the response deadline after opening the door.

Run with python -m examples.corpus.sismic.heating_stop
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "heating is off",
        "states": {
            "heating is off": state(on={"heating_on": transition("heating is on")}),
            "heating is on": state(
                on={
                    "heating_off": transition("heating is off"),
                    "door_opened": transition("heating is on while door is opened"),
                }
            ),
            "heating is on while door is opened": state(
                on={
                    "heating_off": transition("heating is off"),
                    "timer_tick": transition("failure"),
                }
            ),
            "failure": state(type="final"),
        },
    }
)


cases = (
    Case(
        "heating-stop",
        "Check the response deadline after opening the door",
        "https://github.com/AlexandreDecan/sismic/blob/f429973ef3e98d064167762d40195345c677bbf4/docs/examples/microwave/heating_off_property.yaml#L8-L32",
        "The monitor allows heating_off until the next timer_tick. Replay a timely shutdown and then a late one.",
        machine,
        [
            ("heating_on", "heating is on"),
            ("door_opened", "heating is on while door is opened"),
            ("heating_off", "heating is off"),
            ("heating_on", "heating is on"),
            ("door_opened", "heating is on while door is opened"),
            ("timer_tick", "failure"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
