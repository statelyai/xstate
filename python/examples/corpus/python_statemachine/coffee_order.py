"""Coffee pickup.

Run with python -m examples.corpus.python_statemachine.coffee_order
"""

from xstate import Machine

from ..case import Case
from ._helpers import chain

machine = Machine(
    chain("pending", ("start", "preparing"), ("finish", "ready"), ("pick_up", "picked_up"))
)

cases = (
    Case(
        "coffee-order",
        "Coffee pickup",
        "https://github.com/fgmacedo/python-statemachine/blob/ec5d8173f740b37941818df13727db9d64ef498d/tests/machines/tutorial_coffee_order.py#L5-L13",
        "Prepare an order, mark it ready and record pickup. The tutorial uses class attributes for these steps.",
        machine,
        [("start", "preparing"), ("finish", "ready"), ("pick_up", "picked_up")],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
