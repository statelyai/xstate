import asyncio

import pytest

from xstate import Actor, Machine, state, transition
from xstate.durable import Durable, DurableHost, OperationReceipt


def test_purchase_and_lifecycle_order():
    calls = []

    def charge(account, *, amount):
        calls.append((account, amount))

    def purchase(scope, enq):
        price = scope.event["price"]
        if scope.context["balance"] < price:
            return None
        enq(charge, "card", amount=price)
        return transition("purchased")

    machine = Machine(
        {
            "context": {"balance": 10},
            "initial": "cart",
            "states": {
                "cart": state(exit=lambda scope, enq: enq("record", "exit"), on={"buy": purchase}),
                "purchased": state(entry=lambda scope, enqueue: enqueue("record", "entry")),
            },
        },
        actions={"record": calls.append},
    )
    with Actor(machine) as actor:
        event = {"type": "buy", "price": 3}
        assert actor.snapshot.can(event)
        assert not actor.snapshot.can({"type": "buy", "price": 11})
        snapshot, effects = machine.transition(actor.snapshot, event)
        assert snapshot.value == "purchased"
        assert not calls and all("scope" not in e.data for e in effects)
        actor.send(event)
        assert calls == ["exit", ("card", 3), "entry"]


def test_enqueue_only_consumes_and_refused_branches_discard_effects():
    def first(scope, enq):
        enq("unexpected")
        return {"guard": lambda: False}

    def second(scope, enq):
        enq.emit("ack")
        enq.raise_event("advance")

    machine = Machine(
        {
            "initial": "a",
            "states": {
                "a": state(on={"try": [first, second], "advance": transition("b")}),
                "b": state(),
            },
        }
    )
    before, _ = machine.initial()
    assert before.can("try")
    after, effects = machine.transition(before, "try")
    assert after.value == "b" and [e.kind for e in effects] == ["emit"]


def test_no_signature_fallback_or_injected_parameters():
    machine = Machine({"on": {"go": lambda scope: {}}})
    with pytest.raises(TypeError):
        machine.run(["go"])
    with pytest.raises(ValueError, match="rejection"):

        def reject(scope, enq):
            enq("work")
            return {"reject": [{"type": "bad"}]}

        Machine({"on": {"go": reject}}).run(["go"])


@pytest.mark.parametrize(
    "params,expected",
    [
        ({}, ((), {})),
        ({"params": None}, ((None,), {})),
        ({"params": [4, "a"]}, ((4, "a"), {})),
        ({"params": {"amount": 5}}, ((), {"amount": 5})),
        ({"args": [4], "kwargs": {"scope": 1, "event": 2}}, ((4,), {"scope": 1, "event": 2})),
    ],
)
def test_identical_json_calls_in_actor_and_durable(params, expected):
    calls = []

    def record(*args, **kwargs):
        calls.append((args, kwargs))
        return True

    machine = Machine.from_json(
        {
            "on": {
                "go": {
                    "guard": {"type": "enabled", **params},
                    "actions": [{"type": "record", **params}],
                }
            }
        },
        actions={"record": record},
        guards={"enabled": record},
    )
    with Actor(machine) as actor:
        actor.send("go")
        assert actor.snapshot.status == "active"

    class Host(DurableHost):
        async def execute(self, op):
            await op.execute_action(machine)
            return OperationReceipt(op)

    async def run():
        durable = Durable(machine, Host())
        await durable.start()
        await durable.send("go")

    asyncio.run(run())
    assert calls == [expected] * 4


def test_json_aliases_forward_arguments_without_mutating_the_definition():
    config = {
        "actions": {"alias": {"type": "record"}},
        "guards": {"allowed": {"when": {"type": "enabled"}}},
        "on": {
            name: {
                "guard": {"type": "allowed", "params": [name]},
                "actions": [{"type": "alias", "params": {"key": name}}],
            }
            for name in ("yes", "no")
        },
    }
    calls = []
    machine = Machine.from_json(
        config,
        guards={"enabled": lambda name: name == "yes"},
        actions={"record": lambda *, key: calls.append(key)},
    )
    with Actor(machine) as actor:
        actor.send("yes")
        actor.send("no")
    assert calls == ["yes"]


def test_json_aliases_resolve_in_choice_actions_and_route_guards():
    calls = []
    choice = Machine.from_json(
        {
            "actions": {"alias": {"type": "record"}},
            "initial": "choose",
            "states": {
                "choose": {
                    "type": "choice",
                    "choice": [{"target": "done", "actions": [{"type": "alias"}]}],
                },
                "done": {"type": "final"},
            },
        },
        actions={"record": lambda: calls.append("choice")},
    )
    with Actor(choice):
        pass
    assert calls == ["choice"]

    routed = Machine.from_json(
        {
            "guards": {"allowed": {"when": {"type": "enabled"}}},
            "initial": "idle",
            "states": {
                "idle": {},
                "ready": {
                    "id": "ready",
                    "route": {"guard": {"type": "allowed"}},
                },
            },
        },
        guards={"enabled": lambda: True},
    )
    assert routed.run([{"type": "xstate.route", "to": "#ready"}]).value == "ready"


@pytest.mark.parametrize(
    "params",
    [
        {"args": "bad"},
        {"kwargs": []},
        {"args": [], "params": {}},
    ],
)
def test_bad_calls_fail_at_import(params):
    with pytest.raises(ValueError):
        Machine.from_json({"entry": {"type": "a", **params}}, actions={"a": lambda: None})
