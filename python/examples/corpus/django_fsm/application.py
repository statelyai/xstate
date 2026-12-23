"""Route a student application through two approvals.

Run with python -m examples.corpus.django_fsm.application
"""

from xstate import transition

from ..case import Case
from ._helpers import workflow

machine = workflow(
    "new",
    new={"draft": transition("draft"), "to_approvement": transition("dept")},
    draft={"to_approvement": transition("dept")},
    dept={"dept_approved": transition("dean"), "dept_rejected": transition("new")},
    dean={"dean_approved": transition("done"), "dean_rejected": transition("dept")},
    done={},
)

cases = (
    Case(
        "application",
        "Route a student application through two approvals",
        "https://github.com/viewflow/django-fsm/blob/2f790c1037665947a509eb461ef72a09e7b4b447/tests/testapp/models.py#L5-L35",
        "A dean can send an application back to the department. A department rejection starts over.",
        machine,
        [
            ("draft", "draft"),
            ("to_approvement", "dept"),
            ("dept_rejected", "new"),
            ("to_approvement", "dept"),
            ("dept_approved", "dean"),
            ("dean_rejected", "dept"),
            ("dept_approved", "dean"),
            ("dean_approved", "done"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
