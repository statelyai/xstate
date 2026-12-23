import asyncio
import json
from dataclasses import FrozenInstanceError, dataclass

import pytest

from xstate import Actor, Machine, State, Transition, on, state, transition
from xstate.checkout import Account, Cancel, Event, Purchase, States, machine, purchase
from xstate.durable import Durable, DurableHost, OperationReceipt


@dataclass(frozen=True)
class Ledger:
    account: Account
    entries: list[Purchase]


def test_typed_api(capsys):
    assert isinstance(state(), State)
    assert isinstance(transition(), Transition)
    item = transition("b")
    with pytest.raises(FrozenInstanceError):
        item.target = "a"
    initial, _ = machine.initial()
    assert not initial.can(Purchase(11))
    assert initial.can(Purchase(1))
    updated, effects = machine.transition(initial, Purchase(1))
    assert updated.context == Account(9)
    assert initial.context == Account(10)
    assert updated.matches(States.PURCHASED)
    assert effects[0].kind == "action" and effects[0].data["kwargs"] == {"amount": 1}
    with Actor(machine) as actor:
        checkpoint = json.loads(json.dumps(actor.get_persisted_snapshot()))
    with Actor.restore(machine.provide(), checkpoint) as actor:
        actor.send(Purchase(4))
        assert actor.get_snapshot().context.balance == 6
        assert actor.snapshot.status == "done"
    assert capsys.readouterr().out == "Charge 4\n"
    assert machine.run([Cancel()]).matches("cancelled")


def test_json_wire_names_and_nested_restore(tmp_path):
    path = tmp_path / "checkout.json"
    config = {
        "context": {"account": {"balance": 9}, "entries": [{"price": 2}]},
        "on": {
            "buy": {
                "context": {"account": {"balance": 6}},
                "actions": [{"type": "record", "params": {"amount": 3}}],
            }
        },
    }
    path.write_text(json.dumps(config))
    calls = []
    m = Machine[Ledger, Purchase].from_json(
        path,
        context_type=Ledger,
        events={"buy": Purchase},
        actions={"record": lambda *, amount: calls.append(amount)},
    )
    assert json.loads(m.to_json()) == config
    with Actor(m.provide()) as actor:
        actor.send(Purchase(3))
        assert actor.snapshot.context.account.balance == 6
        assert calls == [3]
        snapshot = m.restore(json.loads(json.dumps(actor.snapshot.to_dict())))
        assert snapshot.context == Ledger(Account(6), [Purchase(2)])


def test_typed_input_output():
    m = Machine[Account, Cancel, Account, Purchase](
        {
            "context": lambda scope: Account(scope.input.balance),
            "initial": "context",
            "states": {
                "context": state(on={Cancel: transition("on")}),
                "on": state(type="final", output=lambda scope: {"price": scope.context.balance}),
            },
        },
        context_type=Account,
        input_type=Account,
        output_type=Purchase,
    )
    final = m.run([Cancel()], input=Account(12))
    assert final.output == Purchase(12)
    assert m.restore(json.loads(json.dumps(final.to_dict()))).output == Purchase(12)


def test_typed_alias_raised_and_lifecycle():
    def queue(scope, enq):
        enq.raise_event(Cancel())

    def enter(scope, enq):
        return transition(context=Account(scope.event.price))

    m = Machine[Account, Event](
        context=Account(2),
        events={"cancel": Cancel},
        initial="a",
        states={
            "a": state(on={Purchase: transition("b")}),
            "b": state(entry=enter, on={Cancel: transition("c")}),
            "c": state(type="final"),
        },
    )
    assert m.run([Purchase(7), Cancel()]).context == Account(7)
    m = Machine[Account, Event](
        context=Account(2),
        events={"cancel": Cancel},
        initial="a",
        states={
            "a": state(on=[on(Purchase, queue), on(Cancel, transition("c"))]),
            "c": state(type="final"),
        },
    )
    assert m.run([Purchase(1)]).status == "done"


def test_duplicate_binding():
    with pytest.raises(ValueError, match="Duplicate"):
        Machine(
            initial="a", states={"a": state(on=[on(Purchase, purchase), on(Purchase, purchase)])}
        )


def test_validation():
    pydantic = pytest.importorskip("pydantic")
    m = Machine[Account, Purchase](
        context=Account(10),
        initial="a",
        states={"a": state(on={Purchase: transition()})},
        pydantic=True,
    )
    with Actor(m) as actor:
        with pytest.raises(pydantic.ValidationError):
            actor.send({"type": "Purchase", "price": "3"})
        actor.send(Purchase(3))
        data = actor.snapshot.to_dict()
    data["context"]["balance"] = "3"
    with pytest.raises(pydantic.ValidationError):
        m.restore(data)


def test_durable_typed(capsys):
    class Host(DurableHost):
        async def execute(self, operation):
            await operation.execute_action(machine)
            return OperationReceipt(operation)

    async def run():
        runner = Durable(machine, Host())
        await runner.start()
        second = Durable(machine, Host())
        await second.restore(json.loads(json.dumps(runner.checkpoint())))
        assert (await second.send(Purchase(3))).context == Account(7)

    asyncio.run(run())
    assert capsys.readouterr().out == "Charge 3\n"


def test_installed_guide():
    import re
    import subprocess
    import sys

    def docs(*args):
        return subprocess.check_output([sys.executable, "-m", "xstate.docs", *args], text=True)

    guide = docs()
    blocks = re.findall(r"```python\n(.*?)```", guide, re.S)
    assert len(blocks) == 2 and blocks[-1] == docs("--example")
    for block in blocks:
        subprocess.run([sys.executable, "-c", block], check=True)


def test_explore_aliases():
    from xstate.system import System
    from xstate.testing import shortest_paths

    m = Machine[Account, Cancel](
        context=Account(9),
        initial="a",
        events={"cancel": Cancel},
        states={"a": state(on={Cancel: transition("b")}), "b": state(type="final")},
    )
    paths = list(shortest_paths(m, [Cancel()]))
    assert paths[-1].snapshot.status == "done"
    assert m.run(paths[-1].events) == paths[-1].snapshot
    system, _ = System.initial(m)
    updated, _ = system.send(Cancel())
    assert updated.snapshot().status == "done"
