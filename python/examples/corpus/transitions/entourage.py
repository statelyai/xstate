"""Restart a departure timer.

Run with python -m examples.corpus.transitions.entourage
"""

from xstate import Machine, state, transition

from ..case import Case


def join_group(scope, enq):
    return {"context": {"entourage": scope.context["entourage"] + 1}}


machine = Machine(
    {
        "initial": "preparing",
        "context": {"entourage": 0},
        "states": {
            "preparing": state(tags=["home", "busy"], on={"done": transition("waiting")}),
            "waiting": state(
                entry=join_group,
                on={"join": transition("waiting", reenter=True), "go": transition("away")},
                after={1000: transition("away")},
            ),
            "away": {},
        },
    }
)

cases = (
    Case(
        "entourage",
        "Restart a departure timer",
        "https://github.com/pytransitions/transitions/blob/bd42b38f3627e6bca7274fb4d9af2e105f75da7c/README.md#L2126-L2156",
        "Each join reenters waiting and increases the group size. The trace supplies the timer event directly after the last join.",
        machine,
        [
            ("done", "waiting", {"entourage": 1}),
            ("join", "waiting", {"entourage": 2}),
            ("join", "waiting", {"entourage": 3}),
            (
                {"type": "xstate.after", "stateId": "waiting", "delay": 1000},
                "away",
                {"entourage": 3},
            ),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
