"""Select a dynamic destination.

Run with python -m examples.corpus.transitions.shuffle
"""

from xstate import Machine, state, transition

from ..case import Case


def shuffle(scope, enq):
    return transition({1: "B", 2: "C", 3: "D"}[scope.event["value"]])


machine = Machine(
    {
        "initial": "A",
        "states": {"A": state(on={"shuffle": shuffle}), "B": {}, "C": {}, "D": {}},
    }
)

cases = (
    Case(
        "shuffle",
        "Select a dynamic destination",
        "https://github.com/pytransitions/transitions/blob/bd42b38f3627e6bca7274fb4d9af2e105f75da7c/examples/Frequently%20asked%20questions.ipynb#L450-L492",
        "The source subclasses Transition to choose the destination. A Python handler can select it from the supplied integer.",
        machine,
        [({"type": "shuffle", "value": 2}, "C")],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
