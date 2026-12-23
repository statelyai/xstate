"""Construct effects for a transition's effects list."""

from collections.abc import Callable
from typing import Any, Generic, ParamSpec, overload

from .model import (
    ActionEffect,
    CancelEffect,
    E,
    Effect,
    EmitEffect,
    RaiseEffect,
    ScheduleEffect,
    SendEffect,
    SpawnEffect,
    StopEffect,
    as_event,
)

P = ParamSpec("P")


@overload
def action(fn: Callable[P, Any], /, *args: P.args, **kwargs: P.kwargs) -> ActionEffect: ...


@overload
def action(fn: str, /, *args: Any, **kwargs: Any) -> ActionEffect: ...


def action(fn: str | Callable[..., Any], /, *args: Any, **kwargs: Any) -> ActionEffect:
    return Effect("action", {"type": fn, "args": args, "kwargs": kwargs})


def emit(event: object) -> EmitEffect:
    return Effect("emit", {"event": as_event(event)})


def raise_event(event: object) -> RaiseEffect:
    """Process an internal event before the next mailbox event."""
    return Effect("raise", {"event": as_event(event)})


def send(event: object, *, to: str = "#_self") -> SendEffect:
    return Effect("send", {"event": as_event(event), "to": to})


def schedule(event: object, *, delay: int, id: str, to: str = "#_self") -> ScheduleEffect:
    if delay < 0:
        raise ValueError("Delay must be nonnegative")
    return Effect("schedule", {"event": as_event(event), "to": to, "delay": delay, "id": id})


def cancel(id: str) -> CancelEffect:
    return Effect("cancel", {"id": id})


def spawn(src: Any, *, id: str, input: Any = None) -> SpawnEffect:
    return Effect("spawn", {"id": id, "src": src, "input": input})


def stop(id: str) -> StopEffect:
    return Effect("stop", {"id": id})


class Enqueue(Generic[E]):
    """Collect a single handler's effects until its branch is selected."""

    def __init__(self, encode: Callable[[E], dict[str, Any]] = as_event) -> None:
        self._encode = encode
        self._effects: list[Effect] = []

    @overload
    def __call__(self, fn: Callable[P, Any], /, *args: P.args, **kwargs: P.kwargs) -> None: ...

    @overload
    def __call__(self, fn: str, /, *args: Any, **kwargs: Any) -> None: ...

    def __call__(self, fn: str | Callable[..., Any], /, *args: Any, **kwargs: Any) -> None:
        self._effects.append(action(fn, *args, **kwargs))

    def emit(self, event: E) -> None:
        self._effects.append(emit(event))

    def raise_event(self, event: E) -> None:
        self._effects.append(raise_event(self._encode(event)))

    def send(self, event: E, *, to: str = "#_self") -> None:
        self._effects.append(send(self._encode(event) if to == "#_self" else event, to=to))

    def schedule(self, event: E, *, delay: int, id: str, to: str = "#_self") -> None:
        self._effects.append(
            schedule(self._encode(event) if to == "#_self" else event, delay=delay, id=id, to=to)
        )

    def cancel(self, id: str) -> None:
        self._effects.append(cancel(id))

    def spawn(self, src: Any, *, id: str, input: Any = None) -> None:
        self._effects.append(spawn(src, id=id, input=input))

    def stop(self, id: str) -> None:
        self._effects.append(stop(id))
