"""Change the meaning of value.

Run with python -m examples.corpus.automat.data_factory
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "initial",
        "states": {
            "initial": state(on={"change": transition("counting", context={"value": 1})}),
            "counting": state(
                on={
                    "value": lambda s, enq: transition(context={"value": s.context["value"] * 2}),
                    "change": transition("appending", context={"items": []}),
                }
            ),
            "appending": state(
                on={
                    "value": lambda s, enq: transition(
                        context={
                            "items": s.context["items"] + list("abc"),
                            "value": len(s.context["items"]) + 3,
                        }
                    )
                }
            ),
        },
    }
)

cases = (
    Case(
        "data-factory",
        "Change the meaning of value",
        "https://github.com/glyph/automat/blob/dfcb74cad3622113fb6a89d75ce823ecf5ecbd88/src/automat/_test/test_type_based.py#L184-L221",
        "The first state doubles a number. The second grows a list by three items per call and reports its length.",
        machine,
        [
            ("change", "counting"),
            ("value", "counting", {"value": 2}),
            ("value", "counting", {"value": 4}),
            ("change", "appending"),
            ("value", "appending", {"value": 3}),
            ("value", "appending", {"value": 6}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
