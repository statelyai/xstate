"""Change insect behavior after cocooning.

Run with python -m examples.corpus.django_fsm.metamorphosis
"""

from xstate import transition

from ..case import Case
from ._helpers import workflow

machine = workflow(
    "CTR",
    CTR={"crawl": transition(context={"motion": "crawl"}), "cocoon": transition("BTF")},
    BTF={"fly": transition(context={"motion": "fly"})},
)

cases = (
    Case(
        "metamorphosis",
        "Change insect behavior after cocooning",
        "https://github.com/viewflow/django-fsm/blob/2f790c1037665947a509eb461ef72a09e7b4b447/tests/testapp/tests/test_state_transitions.py#L6-L46",
        "Keep the database choice codes. State-local handlers expose the proxy methods without constructing Django proxy objects.",
        machine,
        [
            ("crawl", "CTR", {"motion": "crawl"}),
            ("cocoon", "BTF"),
            ("fly", "BTF", {"motion": "fly"}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
