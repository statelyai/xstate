"""Preserve a zero-valued state.

Run with python -m examples.corpus.django_fsm.zero
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "1",
        "context": {"code": 1},
        "on": {"remove": transition(".2", context={"code": 2})},
        "states": {
            "1": state(on={"reset": transition("0", context={"code": 0})}),
            "0": {},
            "2": {},
        },
    }
)

cases = (
    Case(
        "zero",
        "Preserve a zero-valued state",
        "https://github.com/viewflow/django-fsm/blob/2f790c1037665947a509eb461ef72a09e7b4b447/tests/testapp/tests/test_fsm__basics__zero_target.py#L5-L20",
        "Use string keys for the integer enum values and keep the original code in context.",
        machine,
        [("reset", "0", {"code": 0}), ("remove", "2", {"code": 2})],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
