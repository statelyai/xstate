"""Notify when the last region finishes.

Run with python -m examples.corpus.transitions.final_callback
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import FINAL

machine = Machine(
    {
        "initial": "A",
        "context": {"complete": False},
        "states": {
            "A": state(on={"to_B": transition("B")}),
            "B": state(
                type="parallel",
                states={
                    "X": FINAL,
                    "Y": state(
                        initial="yI",
                        states={
                            "yI": state(on={"final_Y": transition("yII")}),
                            "yII": FINAL,
                        },
                    ),
                    "Z": state(
                        initial="zI",
                        states={
                            "zI": state(on={"final_Z": transition("zII")}),
                            "zII": FINAL,
                        },
                    ),
                },
                on_done=transition(context={"complete": True}),
            ),
        },
    }
)

cases = (
    Case(
        "final-callback",
        "Notify when the last region finishes",
        "https://github.com/pytransitions/transitions/blob/bd42b38f3627e6bca7274fb4d9af2e105f75da7c/README.md#L1611-L1657",
        "X finishes on entry. The parent records completion after Y and Z finish, replacing the source print callback.",
        machine,
        [
            ("to_B", {"B": {"X": {}, "Y": "yI", "Z": "zI"}}),
            ("final_Y", {"B": {"X": {}, "Y": "yII", "Z": "zI"}}, {"complete": False}),
            ("final_Z", {"B": {"X": {}, "Y": "yII", "Z": "zII"}}, {"complete": True}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
