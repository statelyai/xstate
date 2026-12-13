"""Public contract checked by both mypy and Pyright."""

from typing import Literal, assert_type

from xstate import Actor, ActorRef, Machine, Snapshot, Transition, state, transition
from xstate.checkout import Account, Cancel, Event, Purchase, machine, purchase
from xstate.durable import Durable, DurableHost

actor = Actor(machine).start()
ref: ActorRef[Account, Event] = actor
assert_type(actor.snapshot.context, Account)
assert_type(actor.get_snapshot().context.balance, int)
assert_type(actor.select(lambda s: s.context.balance).get(), int)
assert_type(machine.provide().run([Cancel()]).context, Account)
assert_type(Actor.restore(machine, actor.get_persisted_snapshot()).snapshot.context, Account)
actor.send(Purchase(1))
target: Transition[Account, Literal["cart"]] = transition("cart")
other = Machine[Account, Event](
    context=Account(5), initial="a", states={"a": state(on={Purchase: purchase})}
)
typed = Machine[Account, Event, int, str](
    context=Account(5), initial="a", states={"a": state(type="final", output="done")}
)
assert_type(Actor(typed, input=1).snapshot.output, str | None)
assert_type(typed.initial(1)[0], Snapshot[Account, Event, str])


async def run(host: DurableHost) -> None:
    runner = Durable(typed, host)
    assert_type(await runner.start(1), Snapshot[Account, Event, str])
    assert_type((await runner.send(Cancel())).context, Account)


for effect in machine.initial()[1]:
    if effect.kind == "schedule":
        assert_type(effect.data["delay"], int | float)
    if effect.kind == "action":
        assert_type(effect.data["kwargs"].get("id", 1) is None, bool)

loaded = Machine[Account, Purchase].from_json(
    {"context": {"balance": 10}}, context_type=Account, events={"buy": Purchase}
)
assert_type(loaded.run([Purchase(2)]).context, Account)
