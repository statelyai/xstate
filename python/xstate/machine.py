"""Statechart definitions and side-effect-free operations."""

from __future__ import annotations

import json
from collections.abc import Callable, Iterable, Mapping
from copy import deepcopy
from dataclasses import is_dataclass
from pathlib import Path
from typing import Any, Generic, Self, TypeVar, cast

from ._codec import decode, encode, is_array, is_object
from .authoring import State, compile_config
from .engine import Engine
from .model import C, E, Event, InputT, MachineEffect, OutputT, Snapshot, as_event

F = TypeVar("F")
Step = tuple[Snapshot[C, E, OutputT], list[MachineEffect]]


class Machine(Generic[C, E, InputT, OutputT]):
    def __init__(
        self,
        config: dict[str, Any] | None = None,
        *,
        context: C | None = None,
        initial: str | None = None,
        states: Mapping[str, State[C, E] | dict[str, Any]] | None = None,
        context_type: type[C] | None = None,
        events: Mapping[str, type[E]] | None = None,
        input_type: type[InputT] | None = None,
        output_type: type[OutputT] | None = None,
        pydantic: bool = False,
        actions: dict[str, Any] | None = None,
        actors: dict[str, Any] | None = None,
        guards: dict[str, Any] | None = None,
        delays: dict[str, Any] | None = None,
        validate: Callable[[str, Any], None] | None = None,
    ):
        if config is not None and any(x is not None for x in (context, initial, states)):
            raise ValueError("Pass a config or keyword declarations")
        self.events: dict[str, type[Any]] = dict(events or {})
        for name, cls in self.events.items():
            if not name or not is_dataclass(cls) or "type" in cls.__dataclass_fields__:
                raise ValueError(f"Expected a dataclass without a type field for {name!r}")
        definition = (
            config
            if config is not None
            else {
                k: v
                for k, v in (
                    ("context", context),
                    ("initial", initial),
                    ("states", dict(states) if states is not None else None),
                )
                if v is not None
            }
        )
        self.config = compile_config(definition, self.events)
        raw = self.config.get("context")
        self.context_type = context_type or (
            cast(type[C], type(raw)) if is_dataclass(raw) else None
        )
        self.input_type = input_type
        self.output_type = output_type
        self.pydantic = pydantic
        self._names: dict[type, str] = {v: k for k, v in self.events.items()}
        if len(self._names) != len(self.events):
            raise ValueError("An event class must have one wire name")
        self._definition: str | None = None
        self.actions = dict(actions or {})
        self.actors = dict(actors or {})
        self.guards = dict(guards or {})
        self.delays = dict(delays or {})
        self._validate = validate
        self._engine = Engine(self)

    @property
    def live_engine(self) -> Engine:
        """Interpreter for actor runtimes that track effect ownership."""
        return self._engine

    def is_active(self, snapshot: Snapshot[C, E, OutputT], state_id: str) -> bool:
        """Check an absolute state ID against the active configuration."""
        return self._engine.ids.get(state_id) in self._engine.active(snapshot.value)

    def _input(self, value: Any) -> InputT | None:
        return decode(self.input_type, value, validate=self.pydantic)

    def _output(self, value: Any) -> OutputT | None:
        return decode(self.output_type, value, validate=self.pydantic)

    def _context(self, value: Any) -> C:
        return decode(self.context_type, value, validate=self.pydantic)

    def _payload(self, event: Event) -> Any:
        cls = self.events.get(event["type"])
        if cls is None:
            return event
        return decode(cls, {k: v for k, v in event.items() if k != "type"}, validate=self.pydantic)

    def encode_event(self, value: E) -> Event:
        """Encode a public event using this machine's wire names."""
        return self._encode(value)

    def _encode(self, value: Any) -> Event:
        event = as_event(value)
        if is_dataclass(value):
            if self.events and type(value) not in self._names:
                raise ValueError(f"Unknown event class {type(value).__name__}")
            event["type"] = self._names.get(type(value), event["type"])
        if self.events and event["type"] in self.events:
            self._payload(event)
        return event

    @classmethod
    def from_json(
        cls,
        definition: str | bytes | dict[str, Any] | Path,
        *,
        context_type: type[C] | None = None,
        events: Mapping[str, type[E]] | None = None,
        input_type: type[InputT] | None = None,
        output_type: type[OutputT] | None = None,
        pydantic: bool = False,
        actions: dict[str, Any] | None = None,
        actors: dict[str, Any] | None = None,
        guards: dict[str, Any] | None = None,
        delays: dict[str, Any] | None = None,
        validate: Callable[[str, Any], None] | None = None,
    ) -> Self:
        """Load a data-only XState definition and bind explicit wire decoders."""
        sources = dict(actions=actions, actors=actors, guards=guards, delays=delays)
        if isinstance(definition, Path):
            definition = definition.read_bytes()
        from .serialization import load_definition

        config = load_definition(definition, sources)
        machine = cls(
            config,
            context_type=context_type,
            events=events,
            input_type=input_type,
            output_type=output_type,
            pydantic=pydantic,
            validate=validate,
            actions=actions,
            actors=actors,
            guards=guards,
            delays=sources["delays"],
        )
        raw = json.loads(definition) if isinstance(definition, (str, bytes)) else definition
        machine._definition = json.dumps(raw, allow_nan=False, ensure_ascii=False)
        return machine

    def to_json(self) -> str:
        """Export a data-only definition. Python functions cannot round-trip."""
        return self._definition or json.dumps(
            encode(self.config), allow_nan=False, ensure_ascii=False
        )

    def provide(
        self,
        *,
        actions: dict[str, Any] | None = None,
        actors: dict[str, Any] | None = None,
        guards: dict[str, Any] | None = None,
        delays: dict[str, Any] | None = None,
    ) -> Self:
        machine = type(self)(
            self.config,
            context_type=self.context_type,
            events=self.events,
            input_type=self.input_type,
            output_type=self.output_type,
            pydantic=self.pydantic,
            actions=self.actions | (actions or {}),
            actors=self.actors | (actors or {}),
            guards=self.guards | (guards or {}),
            delays=self.delays | (delays or {}),
            validate=self._validate,
        )

        machine._definition = self._definition
        return machine

    def _checked(
        self, step: tuple[Snapshot[C, E, OutputT], list[F]]
    ) -> tuple[Snapshot[C, E, OutputT], list[F]]:
        snapshot, _ = step
        if self._validate:
            self._validate("context", snapshot.context)
            if snapshot.status == "done":
                self._validate("output", snapshot.output)
        return step

    def initial(self, input: InputT | None = None) -> Step[C, E, OutputT]:
        if self._validate:
            self._validate("input", input)
        return self._checked(self._engine.initial(input))

    def transition(self, snapshot: Snapshot[C, E, OutputT], event: E) -> Step[C, E, OutputT]:
        if snapshot.status != "active":
            return snapshot, []
        return self.transition_wire(snapshot, self.encode_event(event))

    def transition_wire(
        self, snapshot: Snapshot[C, E, OutputT], data: Event
    ) -> Step[C, E, OutputT]:
        """Process a wire-format event from an actor host."""
        if snapshot.status != "active":
            return snapshot, []
        data = as_event(data)
        if self._validate:
            self._validate("event", data)
        return self._checked(self._engine.transition(snapshot, data))

    def can(self, snapshot: Snapshot[C, E, OutputT], event: E) -> bool:
        return self.check(snapshot, event)["status"] in ("accepted", "partial")

    def check(self, snapshot: Snapshot[C, E, OutputT], event: E) -> dict[str, Any]:
        if snapshot.status != "active":
            return {"status": "unhandled"}
        data = self.encode_event(event)
        if self._validate:
            self._validate("event", data)
        return self._engine.check(snapshot, data)

    def run(self, events: Iterable[E], *, input: InputT | None = None) -> Snapshot[C, E, OutputT]:
        """Fold an event trace without executing effects."""
        snapshot, _ = self.initial(input)
        for event in events:
            snapshot, _ = self.transition(snapshot, event)
        return snapshot

    def restore(self, data: dict[str, Any]) -> Snapshot[C, E, OutputT]:
        required = {"id", "version", "value", "status", "context", "history", "inputs", "outputs"}
        if (
            not is_object(data)
            or not required <= data.keys()
            or data.keys() - required - {"output", "error"}
        ):
            raise ValueError("Invalid checkpoint fields")
        for key in ("id", "version"):
            if data[key] != self.config.get(key):
                raise ValueError(f"Checkpoint {key} does not match machine")
        if data.get("status") not in ("active", "done", "stopped", "error"):
            raise ValueError("Invalid checkpoint status")
        for key in ("context", "history", "inputs", "outputs"):
            if not isinstance(data.get(key), dict):
                raise ValueError(f"Invalid checkpoint {key}")
        fields = deepcopy(data)
        del fields["id"], fields["version"]
        active = self._engine.active(fields["value"])
        active_ids = {self._engine.names[path] for path in active}
        if fields["inputs"].keys() - active_ids or fields["outputs"].keys() - active_ids:
            raise ValueError("Checkpoint refers to an inactive state")
        for name, remembered in fields["history"].items():
            path = self._engine.ids.get(name)
            if path is None or self._engine.kind[path] != "history" or not is_array(remembered):
                raise ValueError(f"Invalid history state {name!r}")
            for child in remembered:
                if not isinstance(child, str):
                    raise ValueError(f"Invalid history target {child!r}")
                target = self._engine.ids.get(child)
                if (
                    target is None
                    or target[: len(path) - 1] != path[:-1]
                    or len(target) < len(path)
                    or self._engine.kind[target] == "history"
                ):
                    raise ValueError(f"Invalid history target {child!r}")
        fields["context"] = self._context(fields["context"])
        if fields["status"] == "done":
            fields["output"] = self._output(fields.get("output"))
        snapshot = Snapshot(**fields, tags=self._engine.tags(active), _machine=self)
        for name, predicate in self.config.get("invariants", {}).items():
            if not predicate(snapshot):
                raise ValueError(f"Checkpoint violates invariant {name!r}")
        return self._checked((snapshot, []))[0]
