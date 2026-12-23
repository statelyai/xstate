"""Use inside a Temporal workflow. The workflow owns the signal handler."""

import asyncio
import inspect
from collections.abc import Callable
from datetime import timedelta
from typing import Any

from temporalio import activity, workflow
from temporalio.exceptions import ActivityError

from ..durable import DurableHost, Operation, OperationReceipt


def action_activity(name: str, fn: Callable[..., Any]) -> Callable:
    """Register a plain action as a Temporal activity accepting a serialized call."""

    @activity.defn(name=name)
    async def execute(call: dict) -> None:
        result = await asyncio.to_thread(fn, *call["args"], **call["kwargs"])
        if inspect.isawaitable(result):
            await result

    return execute


class TemporalHost(DurableHost):
    """Map named actions and invoked logic to registered Temporal activities."""

    def __init__(self, *, timeout: timedelta = timedelta(minutes=5)):
        self.timeout = timeout
        self._mailbox: asyncio.Queue[dict] = asyncio.Queue()
        self._timers: dict[str, asyncio.TimerHandle] = {}
        self._activities: dict[str, asyncio.Task] = {}
        self._receipts: dict[str, OperationReceipt] = {}

    def now_ms(self) -> int:
        return workflow.time_ns() // 1_000_000

    def signal(self, event: dict) -> None:
        self._mailbox.put_nowait(event)

    async def wait_for_event(self, id: str) -> dict:
        return await self._mailbox.get()

    async def execute(self, operation: Operation) -> OperationReceipt:
        if receipt := self._receipts.get(operation.id):
            return receipt
        kind = operation.effect.kind
        data = operation.effect.data
        if kind == "action" and isinstance(data["type"], str):
            await workflow.execute_activity(
                data["type"],
                {"args": data["args"], "kwargs": data["kwargs"]},
                activity_id=operation.id,
                start_to_close_timeout=self.timeout,
            )
        elif kind in {"schedule", "cancel"}:
            previous = self._timers.pop(data["id"], None)
            if previous:
                previous.cancel()
            if kind == "schedule":
                self._timers[data["id"]] = asyncio.get_running_loop().call_later(
                    data["delay"] / 1000, self.signal, data["event"]
                )
        elif kind == "spawn" and isinstance(data["src"], str):
            self._activities[data["id"]] = asyncio.create_task(self._invoke(operation))
        elif kind == "stop":
            task = self._activities.pop(data["id"], None)
            if task:
                task.cancel()
        elif kind == "log":
            workflow.logger.info(" ".join(map(str, data["args"])))
        else:
            raise NotImplementedError(f"TemporalHost needs a custom handler for {kind}")
        receipt = OperationReceipt(operation)
        self._receipts[operation.id] = receipt
        return receipt

    async def _invoke(self, operation: Operation) -> None:
        data = operation.effect.data
        reply = {"actorId": data["id"], "sessionId": data["sessionId"]}
        timer = None
        if data.get("timeout") is not None:
            timer = asyncio.get_running_loop().call_later(
                data["timeout"] / 1000, self.signal, {**reply, "type": "xstate.timeout.actor"}
            )
        try:
            output = await workflow.execute_activity(
                data["src"],
                data.get("input"),
                activity_id=operation.id,
                start_to_close_timeout=self.timeout,
            )
        except ActivityError as error:
            self.signal({**reply, "type": "xstate.error.actor", "error": str(error)})
        else:
            self.signal({**reply, "type": "xstate.done.actor", "output": output})
        finally:
            if timer:
                timer.cancel()
            if self._activities.get(data["id"]) is asyncio.current_task():
                del self._activities[data["id"]]
