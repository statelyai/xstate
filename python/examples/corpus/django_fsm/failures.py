"""Keep the source or enter an error state.

Run with python -m examples.corpus.django_fsm.failures
"""

from xstate import transition

from ..case import Case
from ._helpers import workflow

machine = workflow(
    "new",
    new={
        "delete": transition(context={"error": "delete"}),
        "publish": transition("crashed", context={"error": "publish"}),
    },
    crashed={},
)

cases = (
    Case(
        "failures",
        "Keep the source or enter an error state",
        "https://github.com/viewflow/django-fsm/blob/2f790c1037665947a509eb461ef72a09e7b4b447/tests/testapp/tests/test_exception_transitions.py#L8-L18",
        "Represent the two thrown exceptions as known results. Failed delete preserves new. Failed publish has a crash target.",
        machine,
        [("delete", "new", {"error": "delete"}), ("publish", "crashed", {"error": "publish"})],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
