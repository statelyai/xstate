"""First matching destination.

Run with python -m examples.corpus.transitions.multi_source
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "solid",
        "on": {"to_liquid": transition(".liquid")},
        "states": {
            **{
                phase: state(on={"transmogrify": transition("plasma")})
                for phase in ("solid", "liquid", "gas")
            },
            "plasma": state(on={"transmogrify": transition("solid")}),
        },
    }
)

cases = (
    Case(
        "multi-source",
        "First matching destination",
        "https://github.com/pytransitions/transitions/blob/bd42b38f3627e6bca7274fb4d9af2e105f75da7c/README.md#L607-L624",
        "Three phases share one destination. The first matching plasma branch wins, so the unreachable gas branch is omitted.",
        machine,
        [("to_liquid", "liquid"), ("transmogrify", "plasma"), ("transmogrify", "solid")],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
