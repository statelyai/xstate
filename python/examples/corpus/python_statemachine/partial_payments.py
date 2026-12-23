"""Split payments.

Run with python -m examples.corpus.python_statemachine.partial_payments
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import FINAL


def payment(scope, enq):
    paid = scope.context["paid"] + scope.event["amount"]
    return transition(
        "processing" if paid >= scope.context["total"] else None, context={"paid": paid}
    )


def add_item(scope, enq):
    return transition(context={"total": scope.context["total"] + scope.event["amount"]})


machine = Machine(
    {
        "initial": "waiting_for_payment",
        "context": {"total": 0, "paid": 0},
        "states": {
            "waiting_for_payment": state(on={"add_to_order": add_item, "receive_payment": payment}),
            "processing": state(on={"process_order": transition("shipping")}),
            "shipping": state(on={"ship_order": transition("completed")}),
            "completed": FINAL,
        },
    }
)

cases = (
    Case(
        "partial-payments",
        "Split payments",
        "https://github.com/fgmacedo/python-statemachine/blob/ec5d8173f740b37941818df13727db9d64ef498d/tests/examples/order_control_machine.py#L13-L49",
        "Accumulate the order total and payment sum in context. The source also stores every payment separately.",
        machine,
        [
            ({"type": "add_to_order", "amount": 7}, "waiting_for_payment", {"total": 7}),
            ({"type": "receive_payment", "amount": 3}, "waiting_for_payment", {"paid": 3}),
            ({"type": "receive_payment", "amount": 4}, "processing", {"paid": 7}),
            ("process_order", "shipping"),
            ("ship_order", "completed"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
