"""Tenacity retry loop.

Run with python -m examples.corpus.wild.tenacity
"""

from xstate import transition

from ..case import Case
from ._helpers import flow


def retry(scope, enq):
    attempts = scope.context["attempts"]
    return transition("exhausted" if attempts >= 2 else "sleeping")


machine = flow(
    "attempt",
    {
        "attempt": {"retryable": retry, "return": "done"},
        "sleeping": {
            "wake": lambda s, enq: transition(
                "attempt", context={"attempts": s.context["attempts"] + 1}
            )
        },
        "done": {},
        "exhausted": {},
    },
    attempts=1,
)

cases = (
    Case(
        "tenacity",
        "Tenacity retry loop",
        "https://github.com/jd/tenacity/blob/72a0d432ffbd14ef7f5d8d41798a3c296db53cfd/tenacity/__init__.py#L423-L509",
        "Name the attempt and sleep phases of the iterator. Use a two-attempt stop policy and deliver the wakeup explicitly.",
        machine,
        [
            ("retryable", "sleeping"),
            ("wake", "attempt", {"attempts": 2}),
            ("retryable", "exhausted"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
