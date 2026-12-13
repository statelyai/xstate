"""Choose the review queue by submitter.

Run with python -m examples.corpus.django_fsm.submission
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "SUBMITTED_BY_ANONYMOUS",
        "states": {
            **{
                f"SUBMITTED_BY_{role}": state(on={"review": transition(f"REVIEW_{role}")})
                for role in ("USER", "ADMIN", "ANONYMOUS")
            },
            "REVIEW_USER": {},
            "REVIEW_ADMIN": {},
            "REVIEW_ANONYMOUS": {},
        },
    }
)

cases = (
    Case(
        "submission",
        "Choose the review queue by submitter",
        "https://github.com/viewflow/django-fsm/blob/2f790c1037665947a509eb461ef72a09e7b4b447/tests/testapp/tests/test_multidecorators.py#L7-L18",
        "Three source-specific decorators become handlers for the same event. Start from the anonymous submission.",
        machine,
        [("review", "REVIEW_ANONYMOUS")],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
