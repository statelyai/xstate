"""Exit two regions from one child.

Run with python -m examples.corpus.transitions.parallel_reset
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "A",
        "states": {
            "A": state(on={"to_C": transition("C")}),
            "B": state(id="B"),
            "C": state(
                type="parallel",
                states={
                    "1": state(
                        initial="a",
                        states={
                            "a": state(on={"go": transition("b")}),
                            "b": state(on={"reset": transition("#B")}),
                            "c": {},
                        },
                    ),
                    "2": state(
                        initial="z",
                        states={"x": {}, "y": {}, "z": state(on={"go": transition("x")})},
                    ),
                },
            ),
        },
    }
)

cases = (
    Case(
        "parallel-reset",
        "Exit two regions from one child",
        "https://github.com/pytransitions/transitions/blob/bd42b38f3627e6bca7274fb4d9af2e105f75da7c/README.md#L1561-L1587",
        "One go event advances two regions. The reset in C_1_b exits C and its other active region.",
        machine,
        [
            ("to_C", {"C": {"1": "a", "2": "z"}}),
            ("go", {"C": {"1": "b", "2": "x"}}),
            ("reset", "B"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
