"""Permit direct entry only during initialization.

Run with python -m examples.corpus.statesman.initial_entry
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import enter

machine = Machine(
    {
        "initial": "uninitialized",
        "states": {
            "uninitialized": state(on={"enter": lambda s, enq: transition(s.event["state"])}),
            "starting": state(),
            "stopping": state(),
        },
    }
)

cases = (
    Case(
        "initial-entry",
        "Permit direct entry only during initialization",
        "https://github.com/opsani/statesman/blob/e898d36eeb5c67a71ee2614c54a2482fd9178f6c/statesman_test.py#L584-L594",
        "Map an initial-only entry policy to a transient permission on the uninitialized state. Later calls stay unhandled instead of raising.",
        machine,
        [(enter("starting"), "starting"), (enter("stopping"), "starting")],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
