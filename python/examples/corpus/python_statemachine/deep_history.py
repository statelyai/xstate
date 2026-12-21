"""Restore a chamber inside a realm.

Run with python -m examples.corpus.python_statemachine.deep_history
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import FINAL

machine = Machine(
    {
        "initial": "realm",
        "states": {
            "realm": state(
                initial="inner",
                states={
                    "inner": state(
                        initial="entrance",
                        states={
                            "entrance": state(on={"explore": transition("chamber")}),
                            "chamber": {},
                        },
                        on={"flee": transition("bridge")},
                    ),
                    "h": state(type="history", history="deep", target="inner"),
                    "bridge": FINAL,
                },
                on={"escape": transition("outside")},
            ),
            "outside": state(on={"return_deep": transition("realm.h")}),
        },
    }
)

cases = (
    Case(
        "deep-history",
        "Restore a chamber inside a realm",
        "https://github.com/fgmacedo/python-statemachine/blob/ec5d8173f740b37941818df13727db9d64ef498d/tests/examples/statechart_history_machine.py#L87-L104",
        "Deep history restores the nested chamber. Fleeing from its parent reaches the bridge.",
        machine,
        [
            ("explore", {"realm": {"inner": "chamber"}}),
            ("escape", "outside"),
            ("return_deep", {"realm": {"inner": "chamber"}}),
            ("flee", {"realm": "bridge"}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
