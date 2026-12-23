"""Checkpointable execution for hosts that journal effects and external events."""

from __future__ import annotations

import inspect
import time
from collections import deque
from collections.abc import Sequence
from copy import deepcopy
from dataclasses import dataclass
from typing import Any, Generic
from urllib.parse import quote

from ._effects import call_action
from .machine import Machine
from .model import C, E, Effect, InputT, OutputT, Snapshot


@dataclass(frozen=True)
class Operation:
    """An idempotency key and effect, scoped to one workflow execution."""

    id: str
    address: str
    effect: Effect

    async def execute_action(self, machine: Machine) -> None:
        """Run an action locally inside the host's journaled step."""
        if self.effect.kind != "action":
            raise ValueError("expected an action")
        result = call_action(machine, self.effect.data)
        if inspect.isawaitable(result):
            await result


@dataclass(frozen=True)
class OperationReceipt:
    """The operation a host accepted and any immediate replies it captured."""

    operation: Operation
    replies: tuple[dict[str, Any], ...] = ()


class DurableHost:
    """Override these hooks to connect a workflow engine or persistent mailbox."""

    async def execute(self, operation: Operation) -> OperationReceipt:
        """Accept one operation and return the journaled receipt."""
        raise NotImplementedError(f"unhandled effect: {operation.effect.kind}")

    async def wait_for_event(self, id: str) -> dict[str, Any]:
        """Return the external event journaled under this wait ID."""
        raise NotImplementedError("host needs a mailbox")

    def now_ms(self) -> int:
        """Use a replay-safe time source when journaling timers."""
        return time.time_ns() // 1_000_000


class Durable(Generic[C, E, OutputT, InputT]):
    """Drive one execution. Each successful turn is a checkpoint boundary."""

    def __init__(self, machine: Machine[C, E, InputT, OutputT], host: DurableHost):
        self.machine = machine
        self.host = host
        self.address = quote(machine.config.get("id", "(machine)"), safe="")
        self._identity = (self.address, machine.config.get("version"))
        self._state: Snapshot | None = None
        self._index = 0
        self._waits = 0
        self._inbox: deque[dict[str, Any]] = deque()
        self._timers: dict[str, dict[str, Any]] = {}
        self._children: dict[str, str] = {}
        self._busy = False

    @property
    def snapshot(self) -> Snapshot[C, E, OutputT]:
        if self._state is None:
            raise RuntimeError("call start or restore first")
        return self._state

    def checkpoint(self) -> dict[str, Any]:
        if self._busy:
            raise RuntimeError("cannot checkpoint during effect execution")
        return deepcopy(
            {
                "address": self.address,
                "version": self._identity[1],
                "snapshot": self.snapshot.to_dict(),
                "nextTransitionIndex": self._index,
                "waits": self._waits,
                "inbox": list(self._inbox),
                "timers": self._timers,
                "children": self._children,
            }
        )

    async def restore(self, checkpoint: dict[str, Any]) -> Snapshot[C, E, OutputT]:
        """Re-arm timers. Previously accepted children remain host-owned."""
        self._require_fresh()
        if (checkpoint["address"], checkpoint["version"]) != self._identity:
            raise ValueError("checkpoint belongs to a different machine or version")
        saved = deepcopy(checkpoint)
        state = self.machine.restore(saved["snapshot"])
        index = saved["nextTransitionIndex"]
        self._busy = True
        try:
            for i, timer in enumerate(saved["timers"].values()):
                remaining = max(0, timer["due"] - self.host.now_ms())
                op = self._schedule(f"restore:{index}:{i}", timer, remaining)
                saved["inbox"].extend((await self._accept(op)).replies)
            self._state = state
            self._index = index
            self._waits = saved["waits"]
            self._inbox = deque(saved["inbox"])
            self._timers = saved["timers"]
            self._children = saved["children"]
            return state
        finally:
            self._busy = False

    def _require_fresh(self) -> None:
        if self._state is not None or self._busy:
            raise RuntimeError("execution already started")

    async def start(self, input: InputT | None = None) -> Snapshot[C, E, OutputT]:
        self._require_fresh()
        return await self._commit(*self.machine.initial(input))

    async def send(self, event: E) -> Snapshot[C, E, OutputT]:
        """Accept one host event. Apply captured replies with step()."""
        return await self._receive(self.machine.encode_event(event))

    async def _receive(self, event: dict[str, Any]) -> Snapshot[C, E, OutputT]:
        if self._busy:
            raise RuntimeError("concurrent durable turns")
        if self.snapshot.status != "active":
            return self.snapshot
        kind = event["type"]
        if kind == "xstate.timer":
            timer = self._timers.get(event["id"])
            if timer is None or timer["occurrence"] != event["occurrence"]:
                return self.snapshot
            if timer["to"] != "#_self":
                delivery = Effect("send", {"to": timer["to"], "event": timer["event"]})
                return await self._commit(self.snapshot, [delivery], fired=timer["id"])
            return await self._commit(
                *self.machine.transition_wire(self.snapshot, timer["event"]), fired=timer["id"]
            )
        if kind in {
            "xstate.done.actor",
            "xstate.error.actor",
            "xstate.timeout.actor",
            "xstate.snapshot.actor",
        }:
            token = self._children.get(event["actorId"])
            if token is None or token != event.get("sessionId"):
                return self.snapshot
        completed = (
            event["actorId"] if kind in ("xstate.done.actor", "xstate.error.actor") else None
        )
        return await self._commit(
            *self.machine.transition_wire(self.snapshot, event), completed=completed
        )

    async def step(self) -> Snapshot[C, E, OutputT]:
        """Consume the next captured reply or wait for an external event."""
        if self._busy:
            raise RuntimeError("concurrent durable turns")
        if self.snapshot.status != "active":
            return self.snapshot
        if self._inbox:
            state = await self._receive(self._inbox[0])
            self._inbox.popleft()
            return state
        self._busy = True
        try:
            event = await self.host.wait_for_event(f"event:{self._waits}")
        finally:
            self._busy = False
        state = await self._receive(event)
        self._waits += 1
        return state

    async def run(self, input: InputT | None = None) -> OutputT | None:
        await self.start(input)
        while self.snapshot.status == "active":
            await self.step()
        if self.snapshot.status != "done":
            raise RuntimeError(self.snapshot.error or self.snapshot.status)
        return self.snapshot.output

    def _schedule(self, key: str, timer: dict[str, Any], delay: int) -> Operation:
        firing = {"type": "xstate.timer", "id": timer["id"], "occurrence": timer["occurrence"]}
        effect = Effect(
            "schedule",
            {
                "id": timer["id"],
                "delay": delay,
                "event": firing,
                "due": timer["due"],
                "delivery": {"to": timer["to"], "event": timer["event"]},
            },
        )
        return Operation(key, self.address, effect)

    async def _accept(self, operation: Operation) -> OperationReceipt:
        return self._check_receipt(operation, await self.host.execute(operation))

    @staticmethod
    def _check_receipt(operation: Operation, receipt: object) -> OperationReceipt:
        if not isinstance(receipt, OperationReceipt):
            raise TypeError("DurableHost.execute must return an OperationReceipt")
        if (receipt.operation.id, receipt.operation.address) != (
            operation.id,
            operation.address,
        ):
            raise ValueError("Operation receipt does not match the requested operation")
        expected = operation.effect
        accepted = receipt.operation.effect
        if expected.kind == accepted.kind == "schedule":
            # A retry keeps the original deadline. Restore recomputes the remaining delay.
            variable = "delay" if operation.id.startswith("restore:") else "due"
            expected = Effect("schedule", {**expected.data, variable: accepted.data.get(variable)})
        if accepted != expected:
            raise ValueError("Operation receipt does not match the requested effect")
        return receipt

    async def _commit(
        self,
        state: Snapshot,
        effects: Sequence[Effect],
        *,
        fired: str | None = None,
        completed: str | None = None,
    ) -> Snapshot[C, E, OutputT]:
        self._busy = True
        timers = self._timers.copy()
        children = self._children.copy()
        if completed is not None:
            children.pop(completed)
        replies: list[dict[str, Any]] = []
        if fired is not None:
            timers.pop(fired)
        try:
            for i, effect in enumerate(effects):
                key = f"{self._index}:{i}"
                data = effect.data
                if effect.kind == "send" and data.get("to", "#_self") == "#_self":
                    replies.append(data["event"])
                    continue
                timer = None
                op = Operation(key, self.address, effect)
                if effect.kind == "schedule":
                    timer_id = data.get("id")
                    if timer_id is None:
                        timer_id = f"@timer:{key}"
                    timer = {
                        "to": "#_self",
                        **data,
                        "id": timer_id,
                        "occurrence": key,
                        "due": self.host.now_ms() + data["delay"],
                    }
                    op = self._schedule(key, timer, data["delay"])
                elif effect.kind == "cancel":
                    timers.pop(data["id"], None)
                elif effect.kind == "spawn":
                    children[data["id"]] = key
                    op = Operation(key, self.address, Effect("spawn", {**data, "sessionId": key}))
                elif effect.kind == "stop":
                    children.pop(data["id"], None)
                receipt = await self._accept(op)
                if timer is not None:
                    accepted = receipt.operation.effect.data
                    timers[accepted["id"]] = {**timer, "due": accepted["due"]}
                replies.extend(receipt.replies)
            if state.status != "active":
                for kind, pending in [("cancel", timers.keys()), ("stop", children.keys())]:
                    for i, item in enumerate(pending):
                        key = f"{self._index}:{kind}:{i}"
                        await self._accept(Operation(key, self.address, Effect(kind, {"id": item})))
                timers.clear()
                children.clear()
            self._state = state
            self._timers = timers
            self._children = children
            self._inbox.extend(replies)
            self._index += 1
            return state
        finally:
            self._busy = False
