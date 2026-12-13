"""Thermostat dead band.

Run with python -m examples.corpus.python_statemachine.air_conditioner
"""

from xstate import Machine, state, transition

from ..case import Case


def sensor(hot=None, cool=None, threshold=20):
    def updated(scope, enq):
        temp = scope.event["temperature"]
        if temp > 25:
            return transition(hot)
        return transition(cool if temp < threshold else None)

    return state(on={"sensor_updated": updated})


machine = Machine(
    {
        "initial": "off",
        "states": {
            "off": sensor(hot="cooling"),
            "cooling": sensor(cool="standby"),
            "standby": sensor(hot="cooling", cool="off", threshold=18),
        },
    }
)

cases = (
    Case(
        "air-conditioner",
        "Thermostat dead band",
        "https://github.com/fgmacedo/python-statemachine/blob/ec5d8173f740b37941818df13727db9d64ef498d/tests/examples/air_conditioner_machine.py#L24-L46",
        "Replay temperature samples instead of reading an async sensor. The standby cutoff differs from the cooling cutoff.",
        machine,
        [
            ({"type": "sensor_updated", "temperature": t}, expected)
            for t, expected in [
                (25, "off"),
                (26, "cooling"),
                (20, "cooling"),
                (19, "standby"),
                (18, "standby"),
                (17, "off"),
            ]
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
