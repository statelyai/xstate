"""Every marked line must fail in both type checkers."""

from typing import Literal

from xstate import Actor, Enqueue, Machine, Transition, on, state, transition
from xstate.checkout import Account, Cancel, Event, Purchase, charge, machine, purchase
from xstate.durable import Durable, DurableHost

actor = Actor(machine).start()
actor.send("cancel")  # error
actor.send(Purchase("10"))  # error
actor.snapshot.can(42)  # error
actor.snapshot.context.missing  # error
actor.select(lambda s: s.context.bad)  # error
machine.run([False])  # error
machine.transition(actor.snapshot, 2)  # error
on(Cancel, purchase)  # error
state(on=[on(Cancel, purchase)])  # error
Machine[Account, Event](context=42)  # error
Machine[Account, Event, int, str]().initial("bad")  # error
enq = Enqueue[Event]()
enq(charge, amount="10")  # error
enq(charge, cost=10)  # error
enq.send("cancel")  # error
invalid: Transition[Account] = transition(context=3)  # error
bad_target: Transition[Account, Literal["cart"]] = transition("nope")  # error


async def bad_host(host: DurableHost) -> None:
    await Durable(machine, host).send(42)  # error


for effect in machine.initial()[1]:
    if effect.kind == "schedule":
        print(effect.data["kwargs"])  # error

Machine[Account, Purchase].from_json({}, context_type=Cancel)  # error
Machine[Account, Purchase].from_json({}, events={"buy": Cancel})  # error
