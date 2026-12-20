"""Read the power state.

Run with python -m examples.corpus.automat.switch
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "off",
        "states": {
            "off": state(
                on={
                    "flip": transition("on"),
                    "query_power": transition(context={"reading": False}),
                }
            ),
            "on": state(
                on={
                    "flip": transition("off"),
                    "query_power": transition(context={"reading": True}),
                }
            ),
        },
    }
)

cases = (
    Case(
        "switch",
        "Read the power state",
        "https://github.com/glyph/automat/blob/dfcb74cad3622113fb6a89d75ce823ecf5ecbd88/docs/examples/lightswitch.py#L9-L49",
        "The query loops in place. Its return value becomes the last reading.",
        machine,
        [
            ("query_power", "off", {"reading": False}),
            ("flip", "on"),
            ("query_power", "on", {"reading": True}),
            ("flip", "off"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
