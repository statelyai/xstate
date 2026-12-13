"""Queue work for the destination state.

Run with python -m examples.corpus.automat.reentrancy
"""

from xstate import Machine, state, transition

from ..case import Case


def startup(scope, enq):
    enq.raise_event("later")
    return transition("second", context={"order": ["startup", "startup done"]})


machine = Machine(
    {
        "initial": "initial",
        "states": {
            "initial": state(on={"start": startup}),
            "second": state(
                on={
                    "later": lambda s, enq: transition(
                        context={"order": [*s.context["order"], "later"]}
                    )
                }
            ),
        },
    }
)

cases = (
    Case(
        "reentrancy",
        "Queue work for the destination state",
        "https://github.com/glyph/automat/blob/dfcb74cad3622113fb6a89d75ce823ecf5ecbd88/src/automat/_test/test_type_based.py#L267-L308",
        "The later event runs in the second state after startup completes.",
        machine,
        [("start", "second", {"order": ["startup", "startup done", "later"]})],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
