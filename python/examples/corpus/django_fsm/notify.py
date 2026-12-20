"""Notify without changing publication state.

Run with python -m examples.corpus.django_fsm.notify
"""

from xstate import transition

from ..case import Case
from ._helpers import workflow

machine = workflow(
    "new",
    new={"publish": transition("published")},
    published={
        "notify_all": lambda s, enq: transition(
            context={"notifications": s.context.get("notifications", 0) + 1}
        ),
        "hide": transition("hidden"),
    },
    hidden={},
)

cases = (
    Case(
        "notify",
        "Notify without changing publication state",
        "https://github.com/viewflow/django-fsm/blob/2f790c1037665947a509eb461ef72a09e7b4b447/tests/testapp/models.py#L94-L109",
        "Count notification requests in place of sending messages. Hiding still requires a published post.",
        machine,
        [
            ("publish", "published"),
            ("notify_all", "published", {"notifications": 1}),
            ("notify_all", "published", {"notifications": 2}),
            ("hide", "hidden"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
