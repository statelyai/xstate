"""Caffeinated walking.

Run with python -m examples.corpus.transitions.coffee_walk
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "standing",
        "on": {"drink": transition(".caffeinated")},
        "states": {
            "standing": state(on={"walk": transition("walking")}),
            "walking": state(on={"stop": transition("standing")}),
            "caffeinated": state(
                initial="dithering",
                states={
                    "dithering": state(on={"walk": transition("running")}),
                    "running": {},
                },
                on={"relax": transition("standing")},
            ),
        },
    }
)

cases = (
    Case(
        "coffee-walk",
        "Caffeinated walking",
        "https://github.com/pytransitions/transitions/blob/bd42b38f3627e6bca7274fb4d9af2e105f75da7c/README.md#L1417-L1462",
        "Use the version with an explicit initial child. A stop while running has no handler, and relax exits the entire compound state.",
        machine,
        [
            ("walk", "walking"),
            ("stop", "standing"),
            ("drink", {"caffeinated": "dithering"}),
            ("walk", {"caffeinated": "running"}),
            ("stop", {"caffeinated": "running"}),
            ("relax", "standing"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
