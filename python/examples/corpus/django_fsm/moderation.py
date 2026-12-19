"""Route a private post to moderators.

Run with python -m examples.corpus.django_fsm.moderation
"""

from xstate import transition

from ..case import Case
from ._helpers import workflow

machine = workflow(
    "new",
    new={
        "publish": lambda s, enq: transition("published" if s.event["public"] else "for_moderators")
    },
    for_moderators={
        "moderate": lambda s, enq: transition("published" if s.event["allowed"] else "rejected")
    },
    published={},
    rejected={},
)

cases = (
    Case(
        "moderation",
        "Route a private post to moderators",
        "https://github.com/viewflow/django-fsm/blob/2f790c1037665947a509eb461ef72a09e7b4b447/tests/testapp/tests/test_multi_resultstate.py#L7-L21",
        "Compute both the publication target and the moderator decision from event payloads.",
        machine,
        [
            ({"type": "publish", "public": False}, "for_moderators"),
            ({"type": "moderate", "allowed": False}, "rejected"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
