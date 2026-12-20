"""State-independent abort and active checks.

Run with python -m examples.corpus.statesman.any_state
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import count


def checkable(name, on=None):
    return state(entry=count("entries"), on={**(on or {}), "check": transition(name, reenter=True)})


machine = Machine(
    {
        "initial": "uninitialized",
        "on": {"abort": transition(".aborted")},
        "states": {
            "uninitialized": state(on={"start": transition("waiting")}),
            "waiting": checkable("waiting", {"run": transition("running")}),
            "running": checkable("running", {"stop": transition("stopped")}),
            "stopped": checkable("stopped"),
            "aborted": checkable("aborted"),
        },
    }
)


cases = (
    Case(
        "abort",
        "Abort from any active state",
        "https://github.com/opsani/statesman/blob/e898d36eeb5c67a71ee2614c54a2482fd9178f6c/README.md#L391-L428",
        "Implement the any-state abort as a root transition. The invalid stop after abort leaves the snapshot unchanged.",
        machine,
        [("start", "waiting"), ("run", "running"), ("abort", "aborted"), ("stop", "aborted")],
    ),
    Case(
        "active-check",
        "Reenter whichever state is active",
        "https://github.com/opsani/statesman/blob/e898d36eeb5c67a71ee2614c54a2482fd9178f6c/README.md#L410-L420",
        "Reuse the abort example. The active-state sentinel becomes a reentering transition on each state, with a counter in place of printing.",
        machine,
        [
            ("start", "waiting", {"entries": 1}),
            ("check", "waiting", {"entries": 2}),
            ("run", "running", {"entries": 3}),
            ("check", "running", {"entries": 4}),
            ("stop", "stopped", {"entries": 5}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
