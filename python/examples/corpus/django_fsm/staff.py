"""Explain a denied review removal.

Run with python -m examples.corpus.django_fsm.staff
"""

from xstate import transition

from ..case import Case
from ._helpers import workflow


def staff_remove(scope, enq):
    if not scope.event["staff"]:
        return {"reject": [{"type": "staff.required"}]}
    return transition("REMOVED")


machine = workflow("NEW", NEW={"remove": staff_remove}, REMOVED={})

cases = (
    Case(
        "staff",
        "Explain a denied review removal",
        "https://github.com/viewflow/django-fsm/blob/2f790c1037665947a509eb461ef72a09e7b4b447/tests/testapp/tests/test_fsm__permissions.py#L10-L25",
        "Represent the unmet permission as a rejection and retry with a staff user. Authentication is external.",
        machine,
        [
            ({"type": "remove", "staff": False}, "NEW"),
            ({"type": "remove", "staff": True}, "REMOVED"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
