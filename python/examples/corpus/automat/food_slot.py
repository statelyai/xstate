"""Restock a vending slot.

Run with python -m examples.corpus.automat.food_slot
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "initial",
        "states": {
            "initial": state(
                on={"start": transition("empty", context={"locked": True, "light": True})}
            ),
            "empty": state(on={"food": transition("ready", context={"light": False})}),
            "ready": state(on={"coin": transition("serving", context={"locked": False})}),
            "serving": state(
                on={"closeDoor": transition("empty", context={"locked": True, "light": True})}
            ),
        },
    }
)

cases = (
    Case(
        "food-slot",
        "Restock a vending slot",
        "https://github.com/glyph/automat/blob/dfcb74cad3622113fb6a89d75ce823ecf5ecbd88/docs/examples/automat_example.py#L34-L119",
        "Expose the constructor’s start event explicitly. Track the lock and empty light in context.",
        machine,
        [
            ("start", "empty"),
            ("food", "ready", {"light": False}),
            ("coin", "serving", {"locked": False}),
            ("closeDoor", "empty", {"locked": True, "light": True}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
