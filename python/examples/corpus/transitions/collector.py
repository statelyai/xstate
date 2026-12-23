"""Return from an embedded counter.

Run with python -m examples.corpus.transitions.collector
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import FINAL


def collect():
    counter = state(
        initial="1",
        states={
            "1": state(on={"increase": transition("2")}),
            "2": state(on={"increase": transition("3"), "decrease": transition("1")}),
            "3": state(on={"decrease": transition("2"), "done": transition("done")}),
            "done": FINAL,
        },
        on={"reset": transition(".1")},
        on_done=transition("waiting"),
    )
    return Machine(
        {
            "initial": "waiting",
            "on": {"collect": transition(".collecting"), "wait": transition(".waiting")},
            "states": {
                "waiting": {},
                "collecting": state(on={"count": transition("counting")}),
                "counting": counter,
            },
        }
    )


machine = collect()

cases = (
    Case(
        "collector",
        "Return from an embedded counter",
        "https://github.com/pytransitions/transitions/blob/bd42b38f3627e6bca7274fb4d9af2e105f75da7c/README.md#L1669-L1717",
        "The remapped done edge returns to waiting. A compound state handles the nested counter and its reset.",
        machine,
        [
            ("collect", "collecting"),
            ("count", {"counting": "1"}),
            ("increase", {"counting": "2"}),
            ("decrease", {"counting": "1"}),
            ("increase", {"counting": "2"}),
            ("increase", {"counting": "3"}),
            ("done", "waiting"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
