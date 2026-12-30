"""Immutable Python declarations compiled to the interpreter's configuration format."""

from __future__ import annotations

from collections.abc import Callable, Iterator, Mapping, Sequence
from dataclasses import dataclass, fields, is_dataclass
from typing import Any, Generic, Literal

from typing_extensions import TypeVar

from ._codec import is_array, is_mapping, is_object, is_sequence
from .effects import Enqueue
from .model import C, E, Effect, Scope

T = TypeVar("T", default=Any)
Target = TypeVar("Target", bound=str, default=str)
Guard = Callable[[], bool] | str | dict[str, Any]
Kind = Literal["atomic", "compound", "final", "history", "parallel", "choice", "fork", "join"]


@dataclass(frozen=True)
class _Declaration(Mapping[str, Any]):
    def __iter__(self) -> Iterator[str]:
        return iter(_declaration_config(self))

    def __len__(self) -> int:
        return len(_declaration_config(self))

    def __getitem__(self, key: str) -> Any:
        return _declaration_config(self)[key]


@dataclass(frozen=True)
class Transition(_Declaration, Generic[C, Target]):
    target: Target | list[Target] | None = None
    context: C | None = None
    guard: Guard | None = None
    effects: list[Effect] | None = None
    input: Any = None
    reenter: bool = False


def transition(
    target: Target | list[Target] | None = None,
    *,
    context: C | None = None,
    guard: Guard | None = None,
    effects: Sequence[Effect] | None = None,
    input: Any = None,
    reenter: bool = False,
) -> Transition[C, Target]:
    """Describe the selected branch. A dataclass replaces context, a dict patches it."""
    return Transition(
        target, context, guard, list(effects) if effects is not None else None, input, reenter
    )


Handler = Callable[[Scope[C, T], Enqueue[Any]], Transition[C, Any] | dict[str, Any] | None]
Branch = Handler[C, T] | Transition[C, Any] | dict[str, Any]
Actions = Handler[C, Any] | Transition[C, Any] | str | dict[str, Any] | list[Any]


@dataclass(frozen=True)
class Binding(Generic[C]):
    event: type[Any]
    handler: Branch[C, Any]


def on(event: type[T], handler: Branch[C, T]) -> Binding[C]:
    """Check that the handler accepts this specific event class."""
    return Binding(event, handler)


@dataclass(frozen=True, kw_only=True)
class State(_Declaration, Generic[C, E]):
    on: Mapping[Any, Branch[C, Any]] | Sequence[Binding[C]] | None = None
    entry: Actions[C] | None = None
    exit: Actions[C] | None = None
    initial: str | None = None
    states: Mapping[str, State[C, E] | dict[str, Any]] | None = None
    type: Kind | None = None
    id: str | None = None
    tags: list[str] | None = None
    after: dict[int | str, Branch[C, Any]] | None = None
    always: Branch[C, Any] | None = None
    invoke: dict[str, Any] | list[dict[str, Any]] | None = None
    on_done: Branch[C, Any] | None = None
    on_error: Branch[C, Any] | None = None
    timeout: str | int | None = None
    on_timeout: Branch[C, Any] | None = None
    output: Any = None
    history: Literal["deep", "shallow"] | None = None
    target: str | None = None
    choice: Callable[[Scope[C, Any]], Transition[C, Any] | dict[str, Any]] | None = None
    route: (
        bool | dict[str, Any] | Callable[[Scope[C, Any]], bool | dict[str, Any] | None] | None
    ) = None
    description: str | None = None
    meta: dict[str, Any] | None = None


state = State


def _declaration_config(value: _Declaration) -> dict[str, Any]:
    names = {"on_done": "onDone", "on_error": "onError", "on_timeout": "onTimeout"}
    return {
        names.get(f.name, f.name): item
        for f in fields(value)
        if (item := getattr(value, f.name)) is not None and not (f.name == "reenter" and not item)
    }


def config(value: Any) -> Any:
    if isinstance(value, _Declaration):
        return _declaration_config(value)
    return value


def compile_config(value: Any, events: dict[str, type]) -> Any:
    """Collect event class keys across nested states before constructing the chart."""
    value = config(value)
    if is_array(value):
        return [compile_config(v, events) for v in value]
    if not is_object(value):
        return value
    result: dict[str, Any] = {}
    for key, item in value.items():
        if key in ("states", "after") and is_mapping(item):
            result[key] = {k: compile_config(v, events) for k, v in item.items()}
        elif key == "on" and (is_mapping(item) or is_sequence(item)):
            pairs = item.items() if is_mapping(item) else ((b.event, b.handler) for b in item)
            branches: dict[str, Any] = {}
            for event, branch in pairs:
                if isinstance(event, type):
                    if not is_dataclass(event) or any(f.name == "type" for f in fields(event)):
                        raise ValueError("Use a dataclass event without a type field")
                    name = next((k for k, v in events.items() if v is event), event.__name__)
                    if events.setdefault(name, event) is not event:
                        raise ValueError(f"Conflicting event classes for {name}")
                elif isinstance(event, str):
                    name = event
                else:
                    raise ValueError("Expected an event name or dataclass")
                if name in branches:
                    raise ValueError(f"Duplicate event binding for {name}")
                branches[name] = compile_config(branch, events)
            result[key] = branches
        elif key in ("context", "input", "output", "meta", "params", "args", "kwargs", "event"):
            result[key] = item
        else:
            result[key] = compile_config(item, events)
    return result
