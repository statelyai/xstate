"""Account verification and rescission.

Run with python -m examples.corpus.python_statemachine.user_status
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import FINAL


def signup(scope, enq):
    if not scope.event.get("token"):
        return {"reject": [{"type": "token.required"}]}
    return transition("signup_complete", context={"verified": True})


machine = Machine(
    {
        "initial": "signup_incomplete",
        "context": {"verified": False},
        "states": {
            "signup_incomplete": state(
                on={"signup": signup, "reject": transition("signup_rejected")}
            ),
            "signup_complete": state(
                on={
                    "enable": transition("operational_enabled"),
                    "reject": transition("signup_rejected"),
                }
            ),
            "operational_enabled": state(
                on={
                    "disable": transition("operational_disabled"),
                    "rescind": transition("operational_rescinded"),
                }
            ),
            "operational_disabled": state(on={"rescind": transition("operational_rescinded")}),
            "signup_rejected": FINAL,
            "operational_rescinded": FINAL,
        },
    }
)

cases = (
    Case(
        "user-status",
        "Account verification and rescission",
        "https://github.com/fgmacedo/python-statemachine/blob/ec5d8173f740b37941818df13727db9d64ef498d/tests/examples/user_machine.py#L66-L92",
        "Represent a missing token as a rejected event. The source raises an exception and binds status to a user model.",
        machine,
        [
            ({"type": "signup"}, "signup_incomplete", {"verified": False}),
            ({"type": "signup", "token": "demo"}, "signup_complete", {"verified": True}),
            ("enable", "operational_enabled"),
            ("disable", "operational_disabled"),
            ("rescind", "operational_rescinded"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
