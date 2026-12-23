"""Refuse an unpaid turn.

Run with python -m examples.corpus.automat.turnstile
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "Locked",
        "states": {
            "Locked": state(
                on={
                    "arm_turned": transition(context={"denied": True}),
                    "fare_paid": transition("Unlocked", context={"denied": False}),
                }
            ),
            "Unlocked": state(on={"arm_turned": transition("Locked")}),
        },
    }
)

cases = (
    Case(
        "turnstile",
        "Refuse an unpaid turn",
        "https://github.com/glyph/automat/blob/dfcb74cad3622113fb6a89d75ce823ecf5ecbd88/docs/examples/turnstile_typified.py#L25-L39",
        "Record the denial and consume one fare on the next arm rotation.",
        machine,
        [
            ("arm_turned", "Locked", {"denied": True}),
            ("fare_paid", "Unlocked"),
            ("arm_turned", "Locked", {"denied": False}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
