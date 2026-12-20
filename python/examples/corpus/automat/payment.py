"""Retry a card purchase.

Run with python -m examples.corpus.automat.payment
"""

from xstate import Machine, state, transition

from ..case import Case


def select_food(scope, enq):
    door = scope.event["door"]
    price = {1: 5, 2: 3, 3: 200}[door]
    if price > scope.context["balance"]:
        return transition(context={"declined": True})
    enq.raise_event({"type": "_dispenseFood", "door": door})
    return transition(context={"balance": scope.context["balance"] - price, "declined": False})


machine = Machine(
    {
        "initial": "idle",
        "context": {"balance": 100},
        "states": {
            "idle": state(
                on={"swipeCard": lambda s, enq: transition("choosing", input=s.event["account"])}
            ),
            "choosing": state(
                on={
                    "selectFood": select_food,
                    "_dispenseFood": lambda s, enq: transition(
                        "idle", context={"door": s.event["door"], "charged": s.input}
                    ),
                }
            ),
        },
    }
)

cases = (
    Case(
        "payment",
        "Retry a card purchase",
        "https://github.com/glyph/automat/blob/dfcb74cad3622113fb6a89d75ce823ecf5ecbd88/docs/examples/automat_card.py#L69-L116",
        "Use the example account balance and menu. A successful deduction raises a dispense event.",
        machine,
        [
            ({"type": "swipeCard", "account": "alice"}, "choosing"),
            ({"type": "selectFood", "door": 3}, "choosing", {"declined": True}),
            (
                {"type": "selectFood", "door": 1},
                "idle",
                {"balance": 95, "door": 1, "charged": "alice"},
            ),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
