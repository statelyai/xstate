"""Require both a title and body.

Run with python -m examples.corpus.django_fsm.content
"""

from xstate import transition

from ..case import Case
from ._helpers import workflow

machine = workflow(
    "draft",
    draft={
        "publish": lambda s, enq: (
            transition("published") if s.event["title"] and s.event["body"] else None
        )
    },
    published={},
)

cases = (
    Case(
        "content",
        "Require both a title and body",
        "https://github.com/viewflow/django-fsm/blob/2f790c1037665947a509eb461ef72a09e7b4b447/README.rst#L109-L117",
        "Evaluate the model condition against the proposed post fields on the event.",
        machine,
        [
            ({"type": "publish", "title": "News", "body": ""}, "draft"),
            ({"type": "publish", "title": "News", "body": "Release"}, "published"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
