"""Number guessing.

Run with python -m examples.corpus.python_statemachine.guess_number
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import FINAL


def guess(scope, enq):
    attempts = scope.context["guesses"]
    delta = scope.event["number"] - scope.context["answer"]
    if attempts >= 5:
        target = "lose"
    elif delta == 0:
        target = "won"
    else:
        target = "low" if delta < 0 else "high"
    return transition(target, context={"guesses": attempts + 1})


machine = Machine(
    {
        "initial": "start",
        "context": {"guesses": 0, "answer": 3},
        "states": {
            **{name: state(on={"guess": guess}) for name in ("start", "low", "high")},
            "won": FINAL,
            "lose": FINAL,
        },
    }
)

cases = (
    Case(
        "guess-number",
        "Number guessing",
        "https://github.com/fgmacedo/python-statemachine/blob/ec5d8173f740b37941818df13727db9d64ef498d/tests/examples/guess_the_number_machine.py#L17-L57",
        "Fix the answer at three for replay. Check the attempt limit before testing the next guess.",
        machine,
        [
            ({"type": "guess", "number": 1}, "low"),
            ({"type": "guess", "number": 5}, "high"),
            ({"type": "guess", "number": 3}, "won", {"guesses": 3}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
