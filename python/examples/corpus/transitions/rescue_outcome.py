"""Alternative final states.

Run with python -m examples.corpus.transitions.rescue_outcome
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import FINAL


def intervene(scope, enq):
    if scope.event["offender_speed"] > scope.context["speed"]:
        return transition("offender_gone")
    return transition("offender_caught")


machine = Machine(
    {
        "initial": "idling",
        "context": {"speed": 10},
        "states": {
            "idling": state(on={"called": transition("rescuing_kitten")}),
            "rescuing_kitten": state(on={"intervene": intervene}),
            "offender_gone": FINAL,
            "offender_caught": FINAL,
        },
    }
)

cases = (
    Case(
        "rescue-outcome",
        "Alternative final states",
        "https://github.com/pytransitions/transitions/blob/bd42b38f3627e6bca7274fb4d9af2e105f75da7c/README.md#L380-L413",
        "Compare two speeds to select the final state. The trace checks the result instead of printing the final callback.",
        machine,
        [
            ("called", "rescuing_kitten"),
            ({"type": "intervene", "offender_speed": 15}, "offender_gone"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
