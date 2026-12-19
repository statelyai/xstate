"""Count unsuccessful heating attempts.

Run with python -m examples.corpus.transitions.melt_attempts
"""

from xstate import Machine, state, transition

from ..case import Case


def try_melt(scope, enq):
    return transition(
        "liquid" if scope.event["hot"] else None,
        context={"attempts": scope.context["attempts"] + 1},
    )


machine = Machine(
    {
        "initial": "solid",
        "context": {"attempts": 0},
        "states": {"solid": state(on={"melt": try_melt}), "liquid": {}},
    }
)

cases = (
    Case(
        "melt-attempts",
        "Count unsuccessful heating attempts",
        "https://github.com/pytransitions/transitions/blob/bd42b38f3627e6bca7274fb4d9af2e105f75da7c/README.md#L842-L869",
        "Replace the random preparation callback with hot flags. A targetless transition preserves each unsuccessful attempt in context.",
        machine,
        [
            ({"type": "melt", "hot": False}, "solid", {"attempts": 1}),
            ({"type": "melt", "hot": False}, "solid", {"attempts": 2}),
            ({"type": "melt", "hot": False}, "solid", {"attempts": 3}),
            ({"type": "melt", "hot": True}, "liquid", {"attempts": 4}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
