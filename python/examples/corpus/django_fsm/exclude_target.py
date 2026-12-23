"""Allow removal only once.

Run with python -m examples.corpus.django_fsm.exclude_target
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "new",
        "context": {"count": 0},
        "states": {
            "new": state(on={"publish": transition("published"), "remove": transition("removed")}),
            "published": state(on={"remove": transition("removed")}),
            "removed": state(
                entry=lambda s, enq: transition(context={"count": s.context["count"] + 1})
            ),
        },
    }
)

cases = (
    Case(
        "exclude-target",
        "Allow removal only once",
        "https://github.com/viewflow/django-fsm/blob/2f790c1037665947a509eb461ef72a09e7b4b447/tests/testapp/tests/test_transition_all_except_target.py#L6-L31",
        "The removed state has no remove handler. Count accepted removals to distinguish a refused repeat from a self-transition.",
        machine,
        [
            ("publish", "published"),
            ("remove", "removed", {"count": 1}),
            ("remove", "removed", {"count": 1}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
