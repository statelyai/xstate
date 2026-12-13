"""Check who can restore a post.

Run with python -m examples.corpus.django_fsm.restore
"""

from xstate import transition

from ..case import Case
from ._helpers import workflow

machine = workflow(
    "new",
    new={
        "restore": lambda s, enq: (
            transition("restored") if s.event["staff"] or s.event["superuser"] else None
        )
    },
    restored={},
)

cases = (
    Case(
        "restore",
        "Check who can restore a post",
        "https://github.com/viewflow/django-fsm/blob/2f790c1037665947a509eb461ef72a09e7b4b447/tests/testapp/models.py#L89-L123",
        "Model the explicit permission check as a handler. The caller supplies the verified staff and superuser flags.",
        machine,
        [
            ({"type": "restore", "staff": False, "superuser": False}, "new"),
            ({"type": "restore", "staff": False, "superuser": True}, "restored"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
