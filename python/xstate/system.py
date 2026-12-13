"""Branch and replay a tree of machines without starting actors or reading a clock."""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
from typing import Any

from .machine import Machine, Step
from .model import Effect, Event, Snapshot

Address = tuple[str, ...]


@dataclass(frozen=True)
class _Instance:
    machine: Machine
    snapshot: Snapshot
    generation: int
    sync: bool


@dataclass(frozen=True)
class _Timer:
    due: float
    sequence: int
    target: Address
    generation: int
    event: Event


@dataclass(frozen=True)
class System:
    """The root address is (). Child addresses append an invocation or spawn id."""

    time: float
    _actors: dict[Address, _Instance] = field(default_factory=dict)
    _timers: dict[tuple[Address, str], _Timer] = field(default_factory=dict)
    _sequence: int = 0
    _stopped: frozenset[Address] = frozenset()

    @classmethod
    def initial(cls, machine: Machine, input: Any = None, *, time: float = 0) -> Result:
        turn = _Turn(cls(time))
        turn.start((), machine, input, False)
        return turn.finish()

    def snapshot(self, address: Address = ()) -> Snapshot:
        return self._actors[address].snapshot

    def send(self, event: object, *, to: Address = ()) -> Result:
        turn = _Turn(self)
        turn.enqueue(to, self._actors[to].machine.encode_event(event))
        return turn.finish()

    def advance(self, milliseconds: float) -> Result:
        if milliseconds < 0:
            raise ValueError("Cannot move time backwards")
        turn = _Turn(self)
        end = self.time + milliseconds
        while turn.timers:
            key = min(turn.timers, key=lambda k: (turn.timers[k].due, turn.timers[k].sequence))
            timer = turn.timers[key]
            if timer.due > end:
                break
            del turn.timers[key]
            turn.time = timer.due
            turn.queue.append((timer.target, timer.generation, timer.event))
            turn.drain()
        turn.time = end
        return turn.finish()


Result = tuple[System, list[tuple[Address, Effect]]]


class _Turn:
    def __init__(self, base: System):
        self.actors = base._actors.copy()
        self.timers = base._timers.copy()
        self.time = base.time
        self.sequence = base._sequence
        self.queue: deque[tuple[Address, int, Event]] = deque()
        self.external: list[tuple[Address, Effect]] = []
        self.stopped = set(base._stopped)
        self.steps = 0

    def next_id(self) -> int:
        self.sequence += 1
        return self.sequence

    def enqueue(self, address: Address, event: Event) -> None:
        self.queue.append((address, self.actors[address].generation, event))

    def start(self, address: Address, machine: Machine, input: Any, sync: bool) -> None:
        if address in self.actors:
            raise ValueError(f"Duplicate actor {address}")
        self.stopped.discard(address)
        step = machine.initial(input)
        self.actors[address] = _Instance(machine, step[0], self.next_id(), sync)
        self.commit(address, step)

    def stop(self, address: Address, *, keep: bool = False) -> None:
        for path in list(self.actors):
            if path[: len(address)] == address and (not keep or path != address):
                del self.actors[path]
        for key in list(self.timers):
            if key[0][: len(address)] == address:
                del self.timers[key]

    def stop_child(self, address: Address, child_id: str) -> None:
        child = (*address, child_id)
        self.stop(child)
        self.stopped.add(child)
        self.timers.pop((address, f"xstate.timeout.actor:{child_id}"), None)

    def commit(self, address: Address, step: Step) -> None:
        snapshot, effects = step
        actor = self.actors[address]
        self.actors[address] = _Instance(actor.machine, snapshot, actor.generation, actor.sync)
        for effect in effects:
            self.execute(address, actor.machine, effect)
        if snapshot.status != "active":
            self.stop(address, keep=True)
        if address:
            identity = {"actorId": address[-1], "sessionId": actor.generation}
            if actor.sync and snapshot.status == "active":
                self.enqueue(
                    address[:-1],
                    {**identity, "type": "xstate.snapshot.actor", "snapshot": snapshot},
                )
            if snapshot.status == "done":
                self.enqueue(
                    address[:-1],
                    {**identity, "type": "xstate.done.actor", "output": snapshot.output},
                )
            elif snapshot.status == "error":
                self.enqueue(
                    address[:-1],
                    {**identity, "type": "xstate.error.actor", "error": snapshot.error},
                )

    def execute(self, address: Address, machine: Machine, effect: Effect) -> None:
        data = effect.data
        if effect.kind == "spawn":
            self.stopped.discard((*address, data["id"]))
            src = data["src"]
            logic = machine.actors[src] if isinstance(src, str) else src
            if isinstance(logic, Machine):
                self.start(
                    (*address, data["id"]),
                    logic,
                    data.get("input"),
                    data.get("syncSnapshot", False),
                )
                if data.get("timeout") is not None:
                    child = self.actors[(*address, data["id"])]
                    sequence = self.next_id()
                    self.timers[address, f"xstate.timeout.actor:{data['id']}"] = _Timer(
                        self.time + data["timeout"],
                        sequence,
                        address,
                        self.actors[address].generation,
                        {
                            "type": "xstate.timeout.actor",
                            "actorId": data["id"],
                            "sessionId": child.generation,
                        },
                    )
                return
        elif effect.kind == "stop":
            child_address = (*address, data["id"])
            if child_address in self.actors:
                self.stop_child(address, data["id"])
                return
            if child_address in self.stopped:
                return
        elif effect.kind == "cancel":
            self.timers.pop((address, data["id"]), None)
            return
        elif effect.kind in ("send", "schedule"):
            to = data.get("to", "#_self")
            target = {"#_self": address, "#_parent": address[:-1]}.get(to, (*address, to))
            if target in self.actors and (address or to != "#_parent"):
                if effect.kind == "send":
                    self.enqueue(target, data["event"])
                else:
                    sequence = self.next_id()
                    self.timers[address, data.get("id") or str(sequence)] = _Timer(
                        self.time + data["delay"],
                        sequence,
                        target,
                        self.actors[target].generation,
                        data["event"],
                    )
                return
        self.external.append((address, effect))

    def drain(self) -> None:
        while self.queue:
            self.steps += 1
            if self.steps > 10000:
                raise RuntimeError("System exceeded 10000 deliveries in one turn")
            path, generation, event = self.queue.popleft()
            actor = self.actors.get(path)
            if not actor or actor.generation != generation or actor.snapshot.status != "active":
                continue
            if event.get("sessionId") is not None and event["type"] in (
                "xstate.snapshot.actor",
                "xstate.done.actor",
                "xstate.error.actor",
                "xstate.timeout.actor",
            ):
                child = self.actors.get((*path, event["actorId"]))
                if not child or child.generation != event["sessionId"]:
                    continue
                if event["type"] in ("xstate.done.actor", "xstate.error.actor"):
                    self.stop_child(path, event["actorId"])
            self.commit(path, actor.machine.transition(actor.snapshot, event))

    def finish(self) -> Result:
        self.drain()
        return (
            System(self.time, self.actors, self.timers, self.sequence, frozenset(self.stopped)),
            self.external,
        )
