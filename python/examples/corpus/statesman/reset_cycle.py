"""Cycle between programmatically registered states.

Run with python -m examples.corpus.statesman.reset_cycle
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "starting",
        "states": {
            "starting": state(on={"finish": transition("stopping")}),
            "stopping": state(on={"reset": transition("starting")}),
        },
    }
)

cases = (
    Case(
        "reset-cycle",
        "Cycle between programmatically registered states",
        "https://github.com/opsani/statesman/blob/e898d36eeb5c67a71ee2614c54a2482fd9178f6c/statesman_test.py#L678-L702",
        "Start in the fixture’s starting state. Exercise both named events and a finish attempt from an incompatible state.",
        machine,
        [("finish", "stopping"), ("finish", "stopping"), ("reset", "starting")],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
