import asyncio
import os

import pytest

pytest.importorskip("temporalio")
from temporalio import activity, workflow
from temporalio.testing import WorkflowEnvironment
from temporalio.worker import Replayer, Worker

from xstate import Effect, Machine
from xstate.adapters.temporal import TemporalHost, action_activity
from xstate.durable import Durable, Operation

calls = []


def record(label, *, amount):
    calls.append((label, amount))


record_activity = action_activity("record", record)


@activity.defn
async def lookup(value: int) -> int:
    calls.append(value)
    return value * 2


@workflow.defn
class Review:
    def __init__(self):
        self.host = TemporalHost()

    @workflow.signal
    def approve(self) -> None:
        self.host.signal({"type": "APPROVE"})

    @workflow.run
    async def run(self) -> str:
        machine = Machine(
            {
                "id": "review",
                "initial": "pending",
                "states": {
                    "pending": {"on": {"APPROVE": {"target": "loading"}}},
                    "loading": {
                        "entry": lambda scope, enq: enq("record", "starting", amount=42),
                        "invoke": {"src": "lookup", "input": 42, "onDone": {"target": "waiting"}},
                    },
                    "waiting": {"after": {"5000": {"target": "done"}}},
                    "done": {"type": "final"},
                },
            }
        )
        execution = Durable(machine, self.host)
        await execution.run()
        return execution.snapshot.value


async def run():
    async with (
        await WorkflowEnvironment.start_time_skipping() as env,
        Worker(
            env.client, task_queue="test", workflows=[Review], activities=[lookup, record_activity]
        ),
    ):
        handle = await env.client.start_workflow(Review.run, id="test", task_queue="test")
        await handle.signal(Review.approve)
        assert await handle.result() == "done"
        await Replayer(workflows=[Review]).replay_workflow(await handle.fetch_history())
        assert calls == [("starting", 42), 42]


@pytest.mark.skipif(
    not os.environ.get("XSTATE_TEST_TEMPORAL"),
    reason="set XSTATE_TEST_TEMPORAL=1 to launch the Temporal test server",
)
def test_temporal_history_replay():
    calls.clear()
    asyncio.run(run())


def test_targetless_timeout_allows_activity_to_finish(monkeypatch):
    async def run():
        release = asyncio.Event()

        async def activity(*args, **kwargs):
            await release.wait()
            return 42

        monkeypatch.setattr(workflow, "execute_activity", activity)
        host = TemporalHost()
        await host.execute(
            Operation(
                "1",
                "root",
                Effect(
                    "spawn",
                    {
                        "src": "lookup",
                        "id": "child",
                        "sessionId": "s",
                        "timeout": 1,
                    },
                ),
            )
        )
        assert (await asyncio.wait_for(host.wait_for_event("a"), 1))[
            "type"
        ] == "xstate.timeout.actor"
        release.set()
        assert (await asyncio.wait_for(host.wait_for_event("b"), 1))["output"] == 42

    asyncio.run(run())


def test_successful_operation_receipt_is_reused_and_failure_retries(monkeypatch):
    attempts = 0

    async def execute_activity(*args, **kwargs):
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise RuntimeError("retry")

    monkeypatch.setattr(workflow, "execute_activity", execute_activity)
    operation = Operation(
        "1:0",
        "root",
        Effect("action", {"type": "record", "args": [], "kwargs": {}}),
    )

    async def run():
        host = TemporalHost()
        with pytest.raises(RuntimeError, match="retry"):
            await host.execute(operation)
        receipt = await host.execute(operation)
        assert await host.execute(operation) is receipt
        assert receipt.operation is operation

    asyncio.run(run())
    assert attempts == 2
