"""Keep a process in startup when its guard fails.

Run with python -m examples.corpus.statesman.refused_run
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import count

machine = Machine(
    {
        "initial": "stopped",
        "states": {
            "stopped": state(on={"start": transition("starting")}),
            "starting": state(
                entry=count("announcements"),
                on={"run": transition("running", guard=lambda: False)},
            ),
            "running": state(),
        },
    }
)

cases = (
    Case(
        "refused-run",
        "Keep a process in startup when its guard fails",
        "https://github.com/opsani/statesman/blob/e898d36eeb5c67a71ee2614c54a2482fd9178f6c/README.md#L465-L485",
        "The source guard always declines run. Record the entry announcement and omit the unreachable random termination branch.",
        machine,
        [("start", "starting", {"announcements": 1}), ("run", "starting", {"announcements": 1})],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
