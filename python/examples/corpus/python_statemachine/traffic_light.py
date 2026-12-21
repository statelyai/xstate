"""Traffic light with shared events.

Run with python -m examples.corpus.python_statemachine.traffic_light
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "green",
        "states": {
            "green": state(on={"slowdown": transition("yellow"), "cycle": transition("yellow")}),
            "yellow": state(on={"stop": transition("red"), "cycle": transition("red")}),
            "red": state(on={"go": transition("green"), "cycle": transition("green")}),
        },
    }
)

cases = (
    Case(
        "traffic-light",
        "Traffic light with shared events",
        "https://github.com/fgmacedo/python-statemachine/blob/ec5d8173f740b37941818df13727db9d64ef498d/tests/examples/reusing_transitions_machine.py#L29-L52",
        "Each edge accepts its own event and the shared cycle event. The trace mixes both forms and omits logging.",
        machine,
        [("slowdown", "yellow"), ("cycle", "red"), ("go", "green")],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
