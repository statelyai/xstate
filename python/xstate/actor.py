"""Local actors with synchronous mailboxes and cancellable asyncio invocations."""

from __future__ import annotations

import asyncio
import heapq
import inspect
import logging
import operator
import threading
import time
from collections import deque
from collections.abc import AsyncIterator, Callable
from copy import deepcopy
from dataclasses import dataclass, field, replace
from itertools import count
from typing import Any, Generic, Protocol, TypeGuard, TypeVar
from uuid import uuid4

from ._codec import encode
from ._effects import call_action
from .machine import Machine
from .model import C, E, Effect, InputT, OutputT, Snapshot, as_event, event_patterns

_RESERVED = {
    "xstate.after",
    "xstate.done.actor",
    "xstate.done.state",
    "xstate.error.actor",
    "xstate.error.execution",
    "xstate.snapshot.actor",
    "xstate.rejection.actor",
    "xstate.timeout.actor",
    "xstate.timeout.state",
}


class Handle(Protocol):
    def cancel(self) -> None: ...


class Clock(Protocol):
    def now(self) -> float: ...
    def call_later(self, delay: float, callback: Callable[[], None]) -> Handle: ...


class _Clock:
    def now(self) -> float:
        return time.time() * 1000

    def call_later(self, delay: float, callback: Callable[[], None]) -> Handle:
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            timer = threading.Timer(delay / 1000, callback)
            timer.daemon = True
            timer.start()
            return timer
        return loop.call_later(delay / 1000, callback)


@dataclass
class _Alarm:
    callback: Callable[[], None] | None

    def cancel(self) -> None:
        self.callback = None


class SimulatedClock:
    """Advance time explicitly, in milliseconds, including nested timers."""

    def __init__(self, now: float = 0):
        self._now = now
        self._queue: list[tuple[float, int, _Alarm]] = []
        self._sequence = count()

    def now(self) -> float:
        return self._now

    def call_later(self, delay: float, callback: Callable[[], None]) -> Handle:
        alarm = _Alarm(callback)
        heapq.heappush(self._queue, (self._now + max(0, delay), next(self._sequence), alarm))
        return alarm

    def advance(self, milliseconds: float) -> None:
        if milliseconds < 0:
            raise ValueError("Cannot reverse time")
        end = self._now + milliseconds
        while self._queue and self._queue[0][0] <= end:
            self._now, _, alarm = heapq.heappop(self._queue)
            if alarm.callback:
                alarm.callback()
        self._now = end


@dataclass(eq=False)
class Subscription:
    _remove: Callable[[], None]

    def unsubscribe(self) -> None:
        self._remove()

    __call__ = unsubscribe


@dataclass(eq=False)
class _Observer:
    next: Callable[[Snapshot], None] | None
    error: Callable[[Any], None] | None
    complete: Callable[[], None] | None


@dataclass(frozen=True)
class CallbackScope:
    """Input and communication hooks provided to a callback invocation."""

    input: Any
    receive: Callable[[Callable[[dict[str, Any]], None]], None]
    send_back: Callable[[str | dict[str, Any]], None]


@dataclass(frozen=True)
class _Callback:
    start: Callable[[CallbackScope], Callable[[], None] | None]


def callback(start: Callable[[CallbackScope], Callable[[], None] | None]) -> _Callback:
    """Create callback logic. Return a cleanup function to release resources on exit."""
    return _Callback(start)


@dataclass(eq=False)
class _Child:
    id: str
    src: Any
    input: Any
    sync: bool
    session: str
    registry_key: str | None = None
    actor: Actor | None = None
    task: asyncio.Future[Any] | None = None
    stream: bool = False
    receivers: list[Callable[[dict[str, Any]], None]] = field(
        default_factory=list[Callable[[dict[str, Any]], None]]
    )
    cleanup: Callable[[], None] | None = None


@dataclass
class _Timer:
    data: dict[str, Any]
    handle: Handle | None = None


def _is_machine(logic: object) -> TypeGuard[Machine]:
    return isinstance(logic, Machine)


def _is_stream(result: object) -> TypeGuard[AsyncIterator[Any]]:
    return isinstance(result, AsyncIterator)


def _notify(callback: Callable[..., Any] | None, *args: Any) -> None:
    if callback is not None:
        try:
            callback(*args)
        except Exception:
            logging.getLogger(__name__).exception("Actor listener failed")


T = TypeVar("T")
RestoreContext = TypeVar("RestoreContext")
RestoreEvent = TypeVar("RestoreEvent")
RestoreInput = TypeVar("RestoreInput")
RestoreOutput = TypeVar("RestoreOutput")


@dataclass(frozen=True)
class Selection(Generic[T]):
    actor: Actor
    lock: threading.RLock
    selector: Callable[[Snapshot], T]
    equal: Callable[[T, T], bool]

    def get(self) -> T:
        return self.selector(self.actor.snapshot)

    def subscribe(self, listener: Callable[[T], None]) -> Subscription:
        current: T

        def update(snapshot: Snapshot) -> None:
            nonlocal current
            value = self.selector(snapshot)
            if not self.equal(current, value):
                current = value
                listener(value)

        with self.lock:
            current = self.get()
            return self.actor.subscribe(update)


class ActorRef(Protocol[C, E, OutputT]):
    """The read and send interface accepted by consumers of a local actor."""

    @property
    def snapshot(self) -> Snapshot[C, E, OutputT]: ...
    def send(self, event: E) -> None: ...


class Actor(Generic[C, E, OutputT, InputT]):
    """Run one machine. All sends within an actor tree share a reentrant lock."""

    def __init__(
        self,
        machine: Machine[C, E, InputT, OutputT],
        *,
        input: InputT | None = None,
        id: str | None = None,
        clock: Clock | None = None,
        registry_key: str | None = None,
        on_rejected_event: Callable[[dict[str, Any]], None] | None = None,
        _parent: Actor | None = None,
        _checkpoint: dict[str, Any] | None = None,
    ):
        self.machine = machine
        self.clock = clock or _Clock()
        self.id = id or machine.config.get("id", "(machine)")
        self.address: str = f"{_parent.address}/{self.id}" if _parent else self.id
        self.session_id = uuid4().hex
        self._parent = _parent
        self._lock: threading.RLock = _parent._lock if _parent else threading.RLock()
        self._registry: dict[str, Actor] = _parent._registry if _parent else {}
        self._registry_key = registry_key
        self._on_rejected_event = on_rejected_event
        self._phase = "new"
        self._processing = False
        self._drain_scheduled = False
        self._loop: asyncio.AbstractEventLoop | None = None
        self._mailbox: deque[tuple[dict[str, Any], _Child | None]] = deque()
        self._observers: list[_Observer] = []
        self._listeners: dict[str, list[Callable[[dict[str, Any]], None]]] = {}
        self._children: dict[str, _Child] = {}
        self._timers: dict[str, _Timer] = {}
        self._checkpoint = _checkpoint
        if _checkpoint is None:
            self._snapshot, self._effects = machine.live_engine.initial_live(input)
        else:
            self._snapshot = machine.restore(_checkpoint["snapshot"])
            self._effects = []

    def get_snapshot(self) -> Snapshot[C, E, OutputT]:
        return self._snapshot

    @property
    def snapshot(self) -> Snapshot[C, E, OutputT]:
        return self._snapshot

    @property
    def children(self) -> dict[str, Actor]:
        with self._lock:
            return {k: c.actor for k, c in self._children.items() if c.actor is not None}

    def select(
        self,
        selector: Callable[[Snapshot[C, E, OutputT]], T],
        equal: Callable[[T, T], bool] = operator.eq,
    ) -> Selection[T]:
        return Selection(self, self._lock, selector, equal)

    def lookup(self, key: str) -> Actor | None:
        with self._lock:
            return self._registry.get(key)

    def __enter__(self) -> Actor[C, E, OutputT, InputT]:
        return self.start()

    def __exit__(self, *exc: object) -> None:
        self.stop()

    def start(self) -> Actor[C, E, OutputT, InputT]:
        with self._lock:
            if self._phase == "closed":
                raise RuntimeError("Cannot restart a stopped actor")
            if self._phase == "new":
                try:
                    self._loop = asyncio.get_running_loop()
                except RuntimeError:
                    self._loop = None
                if self._registry_key is not None:
                    if self._registry_key in self._registry:
                        raise ValueError(f"Duplicate registry key: {self._registry_key}")
                    self._registry[self._registry_key] = self
                self._phase = "running"
                self._drain(initial=True)
        return self

    def stop(self) -> None:
        with self._lock:
            if self._phase != "closed":
                self._snapshot = replace(self.snapshot, status="stopped")
                self._close()

    def _close(self) -> None:
        self._phase = "closed"
        if self._registry_key is not None and self._registry.get(self._registry_key) is self:
            del self._registry[self._registry_key]
        self._mailbox.clear()
        for key in list(self._timers):
            self._cancel(key)
        for key in list(self._children):
            self._stop_child(key)
        observers = tuple(self._observers)
        self._observers.clear()
        for listeners in self._listeners.values():
            listeners.clear()
        self._listeners.clear()
        for observer in observers:
            self._finish(observer)

    def _finish(self, observer: _Observer) -> None:
        if self.snapshot.status == "error":
            _notify(observer.error, self.snapshot.error)
        else:
            _notify(observer.complete)

    def subscribe(
        self,
        callback: Callable[[Snapshot[C, E, OutputT]], None] | None = None,
        *,
        error: Callable[[Any], None] | None = None,
        complete: Callable[[], None] | None = None,
    ) -> Subscription:
        observer = _Observer(callback, error, complete)
        with self._lock:
            if self._phase == "closed":
                self._finish(observer)
            else:
                self._observers.append(observer)
        return self._subscription(self._observers, observer)

    def on(self, type: str, callback: Callable[[dict[str, Any]], None]) -> Subscription:
        with self._lock:
            listeners = self._listeners.setdefault(type, [])
            if self._phase != "closed":
                listeners.append(callback)
        return self._subscription(listeners, callback)

    def _subscription(self, collection: list[Any], item: Any) -> Subscription:
        def remove() -> None:
            with self._lock:
                if item in collection:
                    collection.remove(item)

        return Subscription(remove)

    def send(self, event: E) -> None:
        self._send_data(self.machine.encode_event(event))

    def _send_data(self, event: dict[str, Any]) -> None:
        private = self.machine.config.get("internalEvents", ())
        if event["type"] in _RESERVED or any(k in private for k in event_patterns(event["type"])):
            _notify(self._on_rejected_event, {"event": event, "reason": "internalEvent"})
            return
        self._enqueue(event.copy())

    def _enqueue(self, event: dict[str, Any], source: _Child | None = None) -> None:
        with self._lock:
            if self._phase != "closed":
                self._mailbox.append((event, source))
                if self._phase == "running" and not self._processing:
                    try:
                        current = asyncio.get_running_loop()
                    except RuntimeError:
                        current = None
                    if self._loop is not None and current is not self._loop:
                        if not self._drain_scheduled:
                            self._drain_scheduled = True
                            self._loop.call_soon_threadsafe(self._drain_from_loop)
                    else:
                        self._drain()

    def _drain_from_loop(self) -> None:
        with self._lock:
            self._drain_scheduled = False
            if self._phase == "running" and not self._processing:
                self._drain()

    def _drain(self, initial: bool = False) -> None:
        self._processing = True
        try:
            if initial:
                if self._checkpoint and self.snapshot.status == "active":
                    for key, child in self._checkpoint["children"].items():
                        self._spawn({**child, "id": key})
                    for timer in self._checkpoint["timers"]:
                        self._schedule(timer)
                self._checkpoint = None
                self._step()
            while self._mailbox:
                event, source = self._mailbox.popleft()
                if source is not None:
                    if self._children.get(source.id) is not source:
                        continue
                    if event["type"] in ("xstate.done.actor", "xstate.error.actor"):
                        self._stop_child(source.id)
                self._step(event)
        except Exception as exc:
            self._snapshot = replace(self.snapshot, status="error", error=exc)
            self._close()
        finally:
            self._processing = False

    def _step(self, event: dict[str, Any] | None = None) -> None:
        engine = self.machine.live_engine
        if event is None:
            effects, self._effects = self._effects, []
        else:
            self._snapshot, effects = engine.transition_live(self.snapshot, event)
        for index, item in enumerate(effects):
            if self._phase == "closed":
                return
            effect = item.effect
            try:
                self._execute(effect)
            except Exception as exc:
                self._snapshot, recovery = engine.recover(
                    self.snapshot, exc, item.owner, owned=True
                )
                active = {engine.names[path] for path in engine.active(self.snapshot.value)}
                remaining = [
                    pending
                    for pending in effects[index + 1 :]
                    if pending.phase == "enter"
                    and pending.owner in active
                    or pending.phase == "exit"
                    and pending.owner not in active
                ]
                for pending in [*remaining, *recovery]:
                    if self._phase == "closed":
                        return
                    self._execute(pending.effect)
                break
        if self.snapshot.status != "error":
            for observer in tuple(self._observers):
                _notify(observer.next, self.snapshot)
        if self.snapshot.status != "active" and self._phase != "closed":
            self._close()

    def _execute(self, effect: Effect) -> None:
        data = effect.data
        match effect.kind:
            case "action":
                result = call_action(self.machine, data)
                if inspect.isawaitable(result):
                    if inspect.iscoroutine(result):
                        result.close()
                    raise TypeError("Use invoke for async work")
            case "log":
                logging.getLogger("xstate").info("%s", " ".join(map(str, data["args"])))
            case "emit":
                event = as_event(data["event"])
                for key in event_patterns(event["type"]):
                    for listener in tuple(self._listeners.get(key, ())):
                        _notify(listener, event)
            case "send":
                self._deliver(data)
            case "schedule":
                self._schedule(data)
            case "cancel":
                self._cancel(data["id"])
            case "spawn":
                self._spawn(data)
            case "stop":
                self._stop_child(data["id"])
            case _:
                raise ValueError(f"Unknown effect: {effect.kind}")

    def _deliver(self, data: dict[str, Any]) -> None:
        target = data.get("to", "#_self")
        if target == "#_self":
            self._enqueue(as_event(data["event"]))
        elif target == "#_parent":
            if self._parent:
                self._parent.send(data["event"])
        elif child := self._children.get(target):
            if child.actor:
                child.actor.send(data["event"])
            else:
                try:
                    for receiver in tuple(child.receivers):
                        receiver(as_event(data["event"]))
                except Exception as exc:
                    self._enqueue(
                        {
                            "type": "xstate.error.actor",
                            "actorId": child.id,
                            "sessionId": child.session,
                            "error": exc,
                        },
                        child,
                    )

    def _schedule(self, data: dict[str, Any]) -> None:
        if data.get("id") is None:
            data = {**data, "id": uuid4().hex}
        key = data["id"]
        self._cancel(key)
        now = self.clock.now()
        if "due" not in data:
            data = {**data, "due": now + data["delay"]}
        timer = self._timers[key] = _Timer(data)

        def fire() -> None:
            with self._lock:
                if self._timers.get(key) is timer:
                    del self._timers[key]
                    event = as_event(data["event"])
                    if event["type"] == "xstate.timeout.actor":
                        if child := self._children.get(event["actorId"]):
                            self._enqueue({**event, "sessionId": child.session}, child)
                    else:
                        self._deliver(data)

        timer.handle = self.clock.call_later(max(0, data["due"] - now), fire)

    def _cancel(self, key: str) -> None:
        timer = self._timers.pop(key, None)
        if timer and timer.handle:
            timer.handle.cancel()

    def _stop_child(self, key: str) -> None:
        child = self._children.pop(key, None)
        if child:
            self._cancel(f"xstate.timeout.actor:{key}")
            if child.actor:
                child.actor.stop()
            child.receivers.clear()
            cleanup, child.cleanup = child.cleanup, None
            _notify(cleanup)
            if child.task and not child.task.done():
                loop = child.task.get_loop()
                try:
                    current = asyncio.get_running_loop()
                except RuntimeError:
                    current = None
                if current is loop:
                    # A stream that exits its own state stops in _consume and finishes cleanup.
                    if not (child.stream and child.task is asyncio.current_task()):
                        child.task.cancel()
                elif not loop.is_closed():
                    loop.call_soon_threadsafe(child.task.cancel)

    def _invoked_source(self, key: str) -> Any:
        chart = self.machine.live_engine
        for path in chart.active(self.snapshot.value):
            if key in chart.invokes[path]:
                return chart.invokes[path][key]["src"]
        raise ValueError(
            f"No active invocation for child {key!r}. Register spawned actors by name."
        )

    def _spawn(self, data: dict[str, Any]) -> None:
        key, src = data["id"], data["src"]
        if src is None:
            src = self._invoked_source(key)
        if key in self._children:
            raise ValueError(f"Duplicate child actor: {key}")
        logic = self.machine.actors[src] if isinstance(src, str) else src
        child = self._children[key] = _Child(
            key,
            src,
            data.get("input"),
            data.get("syncSnapshot", False),
            uuid4().hex,
            data.get("registryKey"),
        )

        def signal(type: str, **payload: Any) -> None:
            event = {
                "type": type,
                "actorId": key,
                "sessionId": child.session,
                **payload,
            }
            self._enqueue(event, child)

        def done(output: Any) -> None:
            signal("xstate.done.actor", output=output)

        def failed(error: Any) -> None:
            signal("xstate.error.actor", error=error)

        if data.get("timeout") is not None:
            self._schedule(
                {
                    "id": f"xstate.timeout.actor:{key}",
                    "delay": data["timeout"],
                    "event": {"type": "xstate.timeout.actor", "actorId": key},
                }
            )
        if _is_machine(logic):
            try:
                actor = child.actor = Actor(
                    logic,
                    input=child.input,
                    id=key,
                    clock=self.clock,
                    _parent=self,
                    _checkpoint=data.get("snapshot"),
                    registry_key=child.registry_key,
                )
            except Exception as exc:
                failed(exc)
                return
            child.session = actor.session_id

            def update(snapshot: Snapshot) -> None:
                if child.sync and snapshot.status == "active":
                    signal("xstate.snapshot.actor", snapshot=snapshot)

            def complete() -> None:
                if actor.snapshot.status == "done":
                    done(actor.snapshot.output)

            actor.on(
                "xstate.rejection",
                lambda event: signal(
                    "xstate.rejection.actor", event=event["event"], rejections=event["rejections"]
                ),
            )
            actor.subscribe(update, error=failed, complete=complete)
            actor.start()
        else:
            try:
                if isinstance(logic, _Callback):

                    def send_back(event: Any) -> None:
                        with self._lock:
                            if self._children.get(key) is child:
                                self.send(event)

                    scope = CallbackScope(child.input, child.receivers.append, send_back)
                    cleanup = logic.start(scope)
                    if self._children.get(key) is child:
                        child.cleanup = cleanup
                    else:
                        _notify(cleanup)
                    return
                result = logic(child.input)
                if _is_stream(result):
                    child.stream = True
                    result = self._consume(child, result)
                if not inspect.isawaitable(result):
                    done(result)
                    return
                try:
                    loop = asyncio.get_running_loop()
                except RuntimeError:
                    if inspect.iscoroutine(result):
                        result.close()
                    raise RuntimeError("Start async invocations in a running event loop") from None
                child.task = asyncio.ensure_future(result, loop=loop)
            except Exception as exc:
                failed(exc)
                return

            def finished(task: asyncio.Future[Any]) -> None:
                try:
                    output = task.result()
                except asyncio.CancelledError:
                    failed(RuntimeError("Invocation cancelled"))
                except Exception as exc:
                    failed(exc)
                else:
                    done(output)

            child.task.add_done_callback(finished)

    async def _consume(self, child: _Child, stream: AsyncIterator[Any]) -> None:
        try:
            async for event in stream:
                with self._lock:
                    if self._children.get(child.id) is not child:
                        return
                    self.send(event)
                    if self._children.get(child.id) is not child:
                        return
        finally:
            if inspect.isasyncgen(stream):
                await stream.aclose()

    async def wait_for(
        self, predicate: Callable[[Snapshot[C, E, OutputT]], bool], timeout: float | None = None
    ) -> Snapshot[C, E, OutputT]:
        """Wait for a matching snapshot. Timeout is in seconds."""
        loop = asyncio.get_running_loop()
        future: asyncio.Future[Snapshot[C, E, OutputT]] = loop.create_future()

        def settle(
            snapshot: Snapshot[C, E, OutputT] | None = None, error: Exception | None = None
        ) -> None:
            if not future.done():
                if error is not None:
                    future.set_exception(error)
                else:
                    assert snapshot is not None
                    future.set_result(snapshot)

        def check(snapshot: Snapshot[C, E, OutputT]) -> None:
            try:
                if predicate(snapshot):
                    loop.call_soon_threadsafe(settle, snapshot)
            except Exception as exc:
                loop.call_soon_threadsafe(settle, None, exc)

        def failed(error: Any) -> None:
            exc = error if isinstance(error, Exception) else RuntimeError(error)
            loop.call_soon_threadsafe(settle, None, exc)

        with self._lock:
            if predicate(self.snapshot):
                return self.snapshot
            subscription = self.subscribe(
                check,
                error=failed,
                complete=lambda: failed(RuntimeError("Actor finished")),
            )
        try:
            return await asyncio.wait_for(future, timeout)
        finally:
            subscription.unsubscribe()

    async def result(self, timeout: float | None = None) -> OutputT | None:
        return (await self.wait_for(lambda s: s.status == "done", timeout)).output

    def get_persisted_snapshot(self) -> dict[str, Any]:
        """Checkpoint a started actor. Pending function invocations restart on restore."""
        with self._lock:
            if self._phase == "new":
                raise RuntimeError("Start the actor before checkpointing")
            children = {}
            for key, child in self._children.items():
                src = child.src
                if not isinstance(src, str):
                    src = next(
                        (name for name, logic in self.machine.actors.items() if logic is child.src),
                        None,
                    )
                    if src is None and self._invoked_source(key) is not child.src:
                        raise ValueError(f"Register child {key!r} by name before checkpointing")
                entry = {
                    "src": src,
                    "input": deepcopy(encode(child.input)),
                    "syncSnapshot": child.sync,
                    "registryKey": child.registry_key,
                }
                if child.actor:
                    entry["snapshot"] = child.actor.get_persisted_snapshot()
                children[key] = entry
            return {
                "id": self.id,
                "snapshot": self.snapshot.to_dict(),
                "children": children,
                "timers": [deepcopy(timer.data) for timer in self._timers.values()],
            }

    @staticmethod
    def restore(
        machine: Machine[RestoreContext, RestoreEvent, RestoreInput, RestoreOutput],
        data: dict[str, Any],
        *,
        clock: Clock | None = None,
    ) -> Actor[RestoreContext, RestoreEvent, RestoreOutput, RestoreInput]:
        return Actor(machine, id=data["id"], clock=clock, _checkpoint=deepcopy(data))
