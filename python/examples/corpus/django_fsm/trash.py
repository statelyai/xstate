"""Dispatch a nested transition during trash.

Run with python -m examples.corpus.django_fsm.trash
"""

from xstate import transition

from ..case import Case
from ._helpers import workflow


def trash(scope, enq):
    enq.raise_event("hide" if scope.event["length"] > 1000 else "remove")
    return transition("REJECTED")


machine = workflow(
    "NEW",
    NEW={"publish": transition("PUBLISHED")},
    PUBLISHED={"trash": trash},
    REJECTED={"hide": transition("HIDDEN"), "remove": transition("REMOVED")},
    HIDDEN={"publish": transition("PUBLISHED")},
    REMOVED={},
)

cases = (
    Case(
        "trash",
        "Dispatch a nested transition during trash",
        "https://github.com/viewflow/django-fsm/blob/2f790c1037665947a509eb461ef72a09e7b4b447/tests/testapp/tests/test_fsm__advanced.py#L20-L48",
        "A long publication passes through REJECTED to HIDDEN in the same step. A shorter one goes to REMOVED.",
        machine,
        [
            ("publish", "PUBLISHED"),
            ({"type": "trash", "length": 1001}, "HIDDEN"),
            ("publish", "PUBLISHED"),
            ({"type": "trash", "length": 1000}, "REMOVED"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
