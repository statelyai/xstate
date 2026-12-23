"""Serialize optional state data.

Run with python -m examples.corpus.automat.serialize
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "start",
        "context": {"core": 4},
        "states": {
            "start": state(on={"next": transition("nodata")}),
            "nodata": state(
                on={
                    "serialize": lambda s, enq: transition(
                        context={"pair": [s.context["core"], None]}
                    ),
                    "data": lambda s, enq: transition("data", input=s.event["datum"]),
                }
            ),
            "data": state(
                on={
                    "serialize": lambda s, enq: transition(
                        context={"pair": [s.context["core"], s.input]}
                    )
                }
            ),
        },
    }
)

cases = (
    Case(
        "serialize",
        "Serialize optional state data",
        "https://github.com/glyph/automat/blob/dfcb74cad3622113fb6a89d75ce823ecf5ecbd88/docs/examples/serialize_machine.py#L23-L46",
        "An explicit query records the core value and any state-local datum as a JSON pair.",
        machine,
        [
            ("next", "nodata"),
            ("serialize", "nodata", {"pair": [4, None]}),
            ({"type": "data", "datum": "hello"}, "data"),
            ("serialize", "data", {"pair": [4, "hello"]}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
