"""Rescue journal.

Run with python -m examples.corpus.transitions.rescue_journal
"""

from xstate import Machine, state, transition

from ..case import Case


def rescue(scope, enq):
    return transition("sweaty", context={"kittens_rescued": scope.context["kittens_rescued"] + 1})


def clean_up(scope, enq):
    return transition("asleep" if scope.event["exhausted"] else "hanging out")


machine = Machine(
    {
        "initial": "asleep",
        "context": {"kittens_rescued": 0},
        "on": {
            "distress_call": transition(".saving the world"),
            "nap": transition(".asleep"),
        },
        "states": {
            "asleep": state(on={"wake_up": transition("hanging out")}),
            "hanging out": state(on={"work_out": transition("hungry")}),
            "hungry": state(on={"eat": transition("hanging out")}),
            "saving the world": state(on={"complete_mission": rescue}),
            "sweaty": state(on={"clean_up": clean_up}),
        },
    }
)

cases = (
    Case(
        "rescue-journal",
        "Rescue journal",
        "https://github.com/pytransitions/transitions/blob/bd42b38f3627e6bca7274fb4d9af2e105f75da7c/README.md#L72-L132",
        "A distress call interrupts the daily routine. The cleanup event supplies the exhaustion decision that the original chooses randomly.",
        machine,
        [
            ("wake_up", "hanging out"),
            ("work_out", "hungry"),
            ("distress_call", "saving the world"),
            ("complete_mission", "sweaty", {"kittens_rescued": 1}),
            ({"type": "clean_up", "exhausted": True}, "asleep"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
