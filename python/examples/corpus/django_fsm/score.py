"""Return a task decision.

Run with python -m examples.corpus.django_fsm.score
"""

from xstate import transition

from ..case import Case
from ._helpers import workflow

machine = workflow(
    "pending",
    pending={
        "review": lambda s, enq: transition("approved" if s.event["score"] >= 80 else "rejected")
    },
    approved={},
    rejected={},
)

cases = (
    Case(
        "score",
        "Return a task decision",
        "https://github.com/viewflow/django-fsm/blob/2f790c1037665947a509eb461ef72a09e7b4b447/README.rst#L162-L168",
        "Map the method's return value to a target. A score of 80 meets the approval threshold.",
        machine,
        [({"type": "review", "score": 80}, "approved")],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
