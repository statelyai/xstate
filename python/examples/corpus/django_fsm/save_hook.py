"""Persist a report after successful transitions.

Run with python -m examples.corpus.django_fsm.save_hook
"""

from xstate import Machine, state, transition

from ..case import Case


def save_report(scope, enq):
    return transition(context={"saves": scope.context["saves"] + 1})


machine = Machine(
    {
        "initial": "NEW",
        "context": {"saves": 0},
        "on": {"remove": transition(".REMOVED")},
        "states": {
            "NEW": state(on={"publish": transition("PUBLISHED")}),
            "PUBLISHED": state(entry=save_report),
            "REMOVED": state(entry=save_report),
        },
    }
)

cases = (
    Case(
        "save-hook",
        "Persist a report after successful transitions",
        "https://github.com/viewflow/django-fsm/blob/2f790c1037665947a509eb461ef72a09e7b4b447/tests/testapp/tests/test_fsm__model.py#L7-L36",
        "Count successful save hooks. The model omits the database write and ignores invalid repeated publication.",
        machine,
        [
            ("publish", "PUBLISHED", {"saves": 1}),
            ("publish", "PUBLISHED", {"saves": 1}),
            ("remove", "REMOVED", {"saves": 2}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
