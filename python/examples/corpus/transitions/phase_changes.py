"""Phase changes.

Run with python -m examples.corpus.transitions.phase_changes
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "solid",
        "states": {
            "solid": state(on={"melt": transition("liquid"), "sublimate": transition("gas")}),
            "liquid": state(on={"evaporate": transition("gas")}),
            "gas": state(on={"ionize": transition("plasma")}),
            "plasma": {},
        },
    }
)

cases = (
    Case(
        "phase-changes",
        "Phase changes",
        "https://github.com/pytransitions/transitions/blob/bd42b38f3627e6bca7274fb4d9af2e105f75da7c/README.md#L246-L270",
        "Melt, evaporate and ionize the same sample. Sublimation provides a direct path from solid to gas.",
        machine,
        [("melt", "liquid"), ("evaporate", "gas"), ("ionize", "plasma")],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
