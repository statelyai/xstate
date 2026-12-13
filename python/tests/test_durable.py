import asyncio
import json

import pytest

from xstate import Effect, Machine
from xstate.durable import Durable, DurableHost, OperationReceipt


class Host(DurableHost):
    def __init__(self):
        self.events = {}
        self.operations = []
        self.receipts = {}
        self.now = 100

    def now_ms(self):
        return self.now

    async def execute(self, operation):
        self.operations.append(operation)
        return self.receipts.setdefault(operation.id, OperationReceipt(operation))

    async def wait_for_event(self, id):
        return self.events[id]


def test_replay_keys_and_inbox_survive_restore():
    machine = Machine(
        {
            "id": "request/review",
            "version": "1",
            "initial": "open",
            "states": {
                "open": {
                    "entry": {"effects": [Effect("send", {"event": {"type": "APPROVE"}})]},
                    "on": {"APPROVE": {"target": "closed", "actions": ["notify"]}},
                },
                "closed": {"type": "final"},
            },
        }
    )

    async def run():
        host = Host()
        first = Durable(machine, host)
        await first.start()
        saved = json.loads(json.dumps(first.checkpoint()))
        assert saved["address"] == "request%2Freview"
        second = Durable(machine, host)
        await second.restore(saved)
        assert (await second.step()).status == "done"
        await Durable(machine, host).run()
        assert [op.id for op in host.operations] == ["1:0", "1:0"]
        saved["version"] = "2"
        with pytest.raises(ValueError):
            await Durable(machine, host).restore(saved)

    asyncio.run(run())


def test_retry_preserves_prior_checkpoint_and_wait_identity():
    calls = []
    machine = Machine(
        {
            "initial": "open",
            "states": {
                "open": {
                    "on": {
                        "FINISH": {
                            "target": "done",
                            "actions": [{"type": "audit", "params": ["FINISH"]}, "notify"],
                        }
                    }
                },
                "done": {"type": "final"},
            },
        },
        actions={"audit": calls.append},
    )

    class Journal(Host):
        async def execute(self, operation):
            if operation.id == "1:0":
                if operation.id not in self.operations:
                    await operation.execute_action(machine)
            elif "1:1" not in self.operations:
                self.operations.append(operation.id)
                raise OSError("retry")
            self.operations.append(operation.id)
            return self.receipts.setdefault(operation.id, OperationReceipt(operation))

    async def run():
        host = Journal()
        host.events["event:0"] = {"type": "FINISH"}
        execution = Durable(machine, host)
        await execution.start()
        saved = execution.checkpoint()
        with pytest.raises(OSError):
            await execution.step()
        assert execution.checkpoint() == saved
        assert (await execution.step()).status == "done"
        assert calls == ["FINISH"]
        assert host.operations == ["1:0", "1:1", "1:0", "1:1"]

    asyncio.run(run())


def test_restore_observes_deadline_and_drops_stale_timer():
    machine = Machine(
        {
            "id": "timer",
            "initial": "pending",
            "states": {
                "pending": {
                    "after": {"50": {"target": "expired"}},
                    "on": {"RESET": {"target": "pending", "reenter": True}},
                },
                "expired": {"type": "final"},
            },
        }
    )

    async def run():
        host = Host()
        first = Durable(machine, host)
        await first.start()
        stale = host.operations[-1].effect.data["event"]
        await first.send("RESET")
        saved = json.loads(json.dumps(first.checkpoint()))
        host.now += 20
        second = Durable(machine, host)
        await second.restore(saved)
        scheduled = host.operations[-1]
        assert scheduled.id == "restore:2:0"
        assert scheduled.effect.data["delay"] == 30
        assert (await second.send(stale)).value == "pending"
        assert (await second.send(scheduled.effect.data["event"])).status == "done"
        assert not second.checkpoint()["timers"]

    asyncio.run(run())


def test_retry_keeps_deadline_from_the_accepted_schedule():
    machine = Machine(
        {
            "entry": {
                "actions": [
                    {"type": "@xstate.raise", "event": {"type": "expire"}, "delay": 50},
                    "work",
                ]
            }
        }
    )

    class Retry(Host):
        failed = False

        async def execute(self, operation):
            if operation.effect.kind == "action" and not self.failed:
                self.failed = True
                self.now += 20
                raise OSError("retry")
            return await super().execute(operation)

    async def run():
        host = Retry()
        execution = Durable(machine, host)
        with pytest.raises(OSError, match="retry"):
            await execution.start()
        await execution.start()
        timer = next(iter(execution.checkpoint()["timers"].values()))
        assert timer["due"] == 150
        assert timer["event"] == {"type": "expire"}

    asyncio.run(run())


def test_reject_concurrent_operations():
    class Waiting(Host):
        async def execute(self, operation):
            with pytest.raises(RuntimeError, match="concurrent"):
                await execution.send("GO")
            with pytest.raises(RuntimeError, match="checkpoint"):
                execution.checkpoint()
            return OperationReceipt(operation)

    execution = Durable(Machine({"entry": {"actions": ["work"]}}), Waiting())
    asyncio.run(execution.start())


def test_child_completion_requires_current_incarnation():
    machine = Machine(
        {
            "initial": "pending",
            "states": {
                "pending": {
                    "invoke": {"id": "worker", "src": "work", "onDone": {"target": "done"}}
                },
                "done": {"type": "final"},
            },
        }
    )

    async def run():
        host = Host()
        execution = Durable(machine, host)
        await execution.start()
        data = host.operations[0].effect.data
        event = {"type": "xstate.done.actor", "actorId": "worker", "output": 7}
        assert (await execution.send({**event, "sessionId": "old"})).status == "active"
        assert (await execution.send({**event, "sessionId": data["sessionId"]})).status == "done"

    asyncio.run(run())


def test_anonymous_timers_are_independent():
    machine = Machine(
        {
            "entry": {
                "actions": [
                    {"type": "@xstate.raise", "event": {"type": "A"}, "delay": 100},
                    {"type": "@xstate.raise", "event": {"type": "B"}, "delay": 200},
                ]
            }
        }
    )

    async def run():
        host = Host()
        execution = Durable(machine, host)
        await execution.start()
        first, second = [op.effect.data["event"] for op in host.operations]
        assert first["id"] != second["id"]
        await execution.send(first)
        assert len(execution.checkpoint()["timers"]) == 1
        await execution.send(second)
        assert not execution.checkpoint()["timers"]

    asyncio.run(run())


def test_completed_child_token_is_retired():
    machine = Machine(
        {
            "context": {"count": 0},
            "invoke": {
                "id": "job",
                "src": "work",
                "onDone": lambda scope, enq: {"context": {"count": scope.context["count"] + 1}},
            },
        }
    )

    async def run():
        execution = Durable(machine, Host())
        await execution.start()
        event = {"type": "xstate.done.actor", "actorId": "job", "sessionId": "0:0"}
        await execution.send(event)
        assert (await execution.send(event)).context["count"] == 1
        assert not execution.checkpoint()["children"]

    asyncio.run(run())


@pytest.mark.parametrize(
    "other",
    [
        {"type": "other", "params": [1]},
        {"type": "audit", "params": [2]},
        {"type": "@xstate.log", "args": ["different"]},
    ],
)
def test_retry_rejects_receipt_for_different_effect(other):
    class Retry(Host):
        async def execute(self, operation):
            if operation.id == "1:1":
                raise OSError("retry")
            return await super().execute(operation)

    async def run():
        machine = Machine(
            {
                "on": {
                    "A": {"actions": [{"type": "audit", "params": [1]}, "finish"]},
                    "B": {"actions": [other]},
                }
            }
        )
        host = Retry()
        runner = Durable(machine, host)
        await runner.start()
        saved = runner.checkpoint()
        with pytest.raises(OSError):
            await runner.send("A")
        with pytest.raises(ValueError, match="receipt"):
            await runner.send("B")
        assert runner.checkpoint() == saved

    asyncio.run(run())


def test_retry_rejects_changed_timer_delivery():
    def timer(name):
        return {"type": "@xstate.raise", "event": {"type": name}, "delay": 10}

    machine = Machine(
        {"on": {"A": {"actions": [timer("first"), "work"]}, "B": {"actions": [timer("second")]}}}
    )

    class Retry(Host):
        async def execute(self, operation):
            if operation.effect.kind == "action":
                raise OSError("retry")
            return await super().execute(operation)

    async def run():
        runner = Durable(machine, Retry())
        await runner.start()
        with pytest.raises(OSError):
            await runner.send("A")
        with pytest.raises(ValueError, match="receipt"):
            await runner.send("B")

    asyncio.run(run())
