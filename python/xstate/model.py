"""Values shared by transition calculation, local actors and durable hosts."""

from __future__ import annotations

import re
from collections.abc import Callable, Iterator
from copy import deepcopy
from dataclasses import dataclass, field, is_dataclass
from typing import TYPE_CHECKING, Any, Generic, Literal, NotRequired, TypedDict

from typing_extensions import TypeVar

from ._codec import encode, is_object

C = TypeVar("C", default=Any)
E = TypeVar("E", default=Any)
InputT = TypeVar("InputT", default=Any)
OutputT = TypeVar("OutputT", default=Any)


if TYPE_CHECKING:
    from .machine import Machine

Event = dict[str, Any]
StateValue = str | dict[str, Any]
Status = Literal["active", "done", "stopped", "error"]


def event_patterns(kind: str) -> Iterator[str]:
    """Match exact names, then successively broader segment wildcards."""
    yield kind
    while "." in kind:
        kind = kind.rsplit(".", 1)[0]
        yield kind + ".*"
    if kind != "*":
        yield "*"


def as_event(event: Any) -> Event:
    if is_dataclass(event) and not isinstance(event, type):
        if hasattr(event, "type"):
            raise ValueError("Event field 'type' is reserved")
        return {"type": type(event).__name__, **encode(event)}
    if isinstance(event, str):
        event = {"type": event}
    if not is_object(event) or not isinstance(event.get("type"), str) or not event["type"]:
        raise ValueError("Expected an event with a nonempty string 'type'")
    return event


@dataclass(frozen=True, slots=True)
class Scope(Generic[C, E, InputT, OutputT]):
    context: C
    event: E
    input: InputT | None = None
    output: OutputT | None = None


K = TypeVar("K", bound=str, default=str, covariant=True)
D = TypeVar("D", default=Any, covariant=True)


@dataclass(frozen=True)
class Effect(Generic[K, D]):
    kind: K
    data: D


class ActionData(TypedDict):
    type: str | Callable[..., Any]
    args: tuple[Any, ...]
    kwargs: dict[str, Any]
    stateId: NotRequired[str]


class EventData(TypedDict):
    event: Event


class SendData(EventData):
    to: NotRequired[str]


class ScheduleData(SendData):
    delay: int | float
    id: str | None
    due: NotRequired[int | float]


class IdData(TypedDict):
    id: str


class SpawnData(IdData):
    src: Any
    input: Any
    sessionId: NotRequired[str]
    registryKey: NotRequired[str]
    timeout: NotRequired[int | float]
    syncSnapshot: NotRequired[bool]


ActionEffect = Effect[Literal["action"], ActionData]
EmitEffect = Effect[Literal["emit"], EventData]
RaiseEffect = Effect[Literal["raise"], EventData]
SendEffect = Effect[Literal["send"], SendData]
ScheduleEffect = Effect[Literal["schedule"], ScheduleData]
CancelEffect = Effect[Literal["cancel"], IdData]
SpawnEffect = Effect[Literal["spawn"], SpawnData]
StopEffect = Effect[Literal["stop"], IdData]
MachineEffect = (
    ActionEffect
    | EmitEffect
    | SendEffect
    | ScheduleEffect
    | CancelEffect
    | SpawnEffect
    | StopEffect
    | Effect[Literal["log"], dict[str, Any]]
)


def _matches(value: StateValue, pattern: StateValue) -> bool:
    if isinstance(pattern, str):
        head, *rest = re.split(r"(?<!\\)\.", pattern, maxsplit=1)
        if isinstance(value, str):
            return value == pattern
        return head in value and (not rest or _matches(value[head], rest[0]))
    return isinstance(value, dict) and all(
        key in value and _matches(value[key], sub) for key, sub in pattern.items()
    )


@dataclass(frozen=True, slots=True)
class Snapshot(Generic[C, E, OutputT]):
    value: StateValue
    context: C
    status: Status = "active"
    output: OutputT | None = None
    history: dict[str, Any] = field(default_factory=dict[str, Any])
    inputs: dict[str, Any] = field(default_factory=dict[str, Any])
    tags: frozenset[str] = frozenset()
    error: Any = None
    outputs: dict[str, Any] = field(default_factory=dict[str, Any])
    _machine: Machine | None = field(default=None, repr=False, compare=False)

    def matches(self, pattern: StateValue) -> bool:
        if isinstance(pattern, str) and pattern.startswith("#"):
            if not self._machine:
                return False
            return self._machine.is_active(self, pattern[1:])
        return _matches(self.value, pattern)

    def has_tag(self, tag: str) -> bool:
        return tag in self.tags

    def can(self, event: E) -> bool:
        return self._machine is not None and self._machine.can(self, event)

    def check(self, event: E) -> dict[str, Any]:
        if self._machine is None or self.status != "active":
            return {"status": "unhandled"}
        return self._machine.check(self, event)

    def to_dict(self) -> dict[str, Any]:
        if not self._machine:
            raise ValueError("Snapshot has no machine")
        return deepcopy(
            {
                "id": self._machine.config.get("id"),
                "version": self._machine.config.get("version"),
                "value": self.value,
                "context": encode(self.context),
                "status": self.status,
                "output": encode(self.output),
                "history": self.history,
                "inputs": encode(self.inputs),
                "outputs": encode(self.outputs),
                "error": str(self.error) if isinstance(self.error, BaseException) else self.error,
            }
        )
