"""Runnable example for the installed agent guide."""

from dataclasses import dataclass, replace
from enum import StrEnum

from xstate import Actor, Enqueue, Machine, Scope, Transition, on, state, transition


@dataclass(frozen=True)
class Account:
    balance: int


@dataclass(frozen=True)
class Purchase:
    price: int


@dataclass(frozen=True)
class Cancel:
    pass


Event = Purchase | Cancel


class States(StrEnum):
    CART = "cart"
    PURCHASED = "purchased"
    CANCELLED = "cancelled"


def charge(*, amount: int) -> None:
    print(f"Charge {amount}")


def can_afford(balance: int, price: int) -> bool:
    return 0 < price <= balance


def purchase(scope: Scope[Account, Purchase], enq: Enqueue[Event]) -> Transition[Account] | None:
    price = scope.event.price
    balance = scope.context.balance
    if not can_afford(balance, price):
        return None
    enq(charge, amount=price)
    return transition(States.PURCHASED, context=replace(scope.context, balance=balance - price))


machine = Machine[Account, Event](
    context=Account(10),
    initial=States.CART,
    states={
        States.CART: state(
            on=[
                on(Purchase, purchase),
                on(Cancel, transition(States.CANCELLED)),
            ]
        ),
        States.PURCHASED: state(type="final"),
        States.CANCELLED: state(type="final"),
    },
)


if __name__ == "__main__":
    with Actor(machine) as actor:
        assert not actor.snapshot.can(Purchase(12))
        actor.send(Purchase(3))
        assert actor.get_snapshot().context.balance == 7
        assert actor.snapshot.matches(States.PURCHASED)
