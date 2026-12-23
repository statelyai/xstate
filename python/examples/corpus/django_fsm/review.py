"""Resolve the target before observing the review.

Run with python -m examples.corpus.django_fsm.review
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "new",
        "states": {
            "new": state(
                on={
                    "review": lambda s, enq: transition(
                        "approved" if s.event["approved"] else "rejected"
                    )
                }
            ),
            "approved": state(entry={"context": {"observed": "approved"}}),
            "rejected": state(entry={"context": {"observed": "rejected"}}),
        },
    }
)

cases = (
    Case(
        "review",
        "Resolve the target before observing the review",
        "https://github.com/viewflow/django-fsm/blob/2f790c1037665947a509eb461ef72a09e7b4b447/tests/testapp/tests/test_fsm__dynamic_target.py#L96-L115",
        "Record the chosen state on entry, mirroring GET_STATE visibility inside the method.",
        machine,
        [({"type": "review", "approved": False}, "rejected", {"observed": "rejected"})],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
