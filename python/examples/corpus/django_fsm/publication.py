"""Block approval and remove from any state.

Run with python -m examples.corpus.django_fsm.publication
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "NEW",
        "on": {"remove": transition(".REMOVED")},
        "states": {
            "NEW": state(
                on={
                    "publish": transition("PUBLISHED"),
                    "approve": transition("APPROVED", guard=lambda: False),
                }
            ),
            "PUBLISHED": state(on={"hide": transition("HIDDEN")}),
            "HIDDEN": {},
            "APPROVED": {},
            "REMOVED": {},
        },
    }
)

cases = (
    Case(
        "publication",
        "Block approval and remove from any state",
        "https://github.com/viewflow/django-fsm/blob/2f790c1037665947a509eb461ef72a09e7b4b447/tests/testapp/tests/test_fsm__basics.py#L16-L40",
        "Keep the always-false approval condition. A root handler implements the wildcard removal.",
        machine,
        [("approve", "NEW"), ("publish", "PUBLISHED"), ("hide", "HIDDEN"), ("remove", "REMOVED")],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
