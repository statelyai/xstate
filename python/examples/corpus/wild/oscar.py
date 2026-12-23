"""Django Oscar order and line statuses.

Run with python -m examples.corpus.wild.oscar
"""

from xstate import transition

from ..case import Case
from ._helpers import flow

machine = flow(
    "Pending",
    {
        "Pending": {
            "process": transition("Being processed", context={"line": "Being processed"}),
            "cancel": transition("Cancelled", context={"line": "Cancelled"}),
        },
        "Being processed": {
            "complete": transition("Complete", context={"line": "Shipped"}),
            "cancel": transition("Cancelled", context={"line": "Cancelled"}),
        },
        "Complete": {},
        "Cancelled": {},
    },
)

cases = (
    Case(
        "oscar",
        "Django Oscar order and line statuses",
        "https://github.com/django-oscar/django-oscar/blob/4890ee2a01465c6a4cf0b69302081606b1ee9eac/sandbox/settings.py#L394-L407",
        "Translate the sandbox pipeline and its order-to-line cascade. A completed order ships the line.",
        machine,
        [
            ("complete", "Pending"),
            ("process", "Being processed"),
            ("complete", "Complete", {"line": "Shipped"}),
            ("cancel", "Complete"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
