"""Translate state lifecycle and serialized actions to deferred effects."""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from .machine import Machine

from ._chart import many
from ._codec import update
from .authoring import config
from .effects import Enqueue
from .model import Effect, Scope, as_event


@dataclass(frozen=True, slots=True)
class OwnedEffect:
    effect: Effect
    owner: str | None = None
    phase: str = "action"


def resolve(value: Any, scope: Scope):
    return config(value(scope)) if callable(value) else value


def run_handler(handler, scope: Scope, machine):
    if not callable(handler):
        return handler
    enq = Enqueue(machine.encode_event)
    result = config(handler(scope, enq))
    if not enq._effects:
        return result
    if result is None:
        result = {}
    if not isinstance(result, dict):
        raise TypeError("An enqueueing handler must return a dictionary or None")
    if "type" in result:
        return {"effects": [*enq._effects, result]}
    return {**result, "effects": [*enq._effects, *many(result.get("effects"))]}


def arguments(data: dict) -> tuple[tuple, dict]:
    """Normalize JSON params and Python calls without consulting the function."""
    if "params" in data:
        if "args" in data or "kwargs" in data:
            raise ValueError("Use either params or args and kwargs")
        params = data["params"]
        if isinstance(params, dict):
            return (), params
        if isinstance(params, list):
            return tuple(params), {}
        return (params,), {}
    args, kwargs = data.get("args", ()), data.get("kwargs", {})
    if not isinstance(args, (list, tuple)) or not isinstance(kwargs, dict):
        raise ValueError("Expected an args array and a kwargs object")
    return tuple(args), kwargs


def call_action(machine: Machine, data: dict[str, Any]) -> Any:
    fn = data["type"]
    if isinstance(fn, str):
        fn = machine.actions[fn]
    return fn(*data["args"], **data["kwargs"])


def milliseconds(value) -> int | float:
    if isinstance(value, (int, float)) and math.isfinite(value) and value >= 0:
        return value
    if isinstance(value, str):
        if value.isdigit():
            return int(value)
        if value.startswith("P"):
            match = re.fullmatch(
                r"P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?", value
            )
            factors = (86400000, 3600000, 60000, 1000)
        else:
            match = re.fullmatch(
                r"(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?(?:(\d+(?:\.\d+)?)ms)?",
                value.strip().lower(),
            )
            factors = (3600000, 60000, 1000, 1)
        if match and any(match.groups()):
            return sum(
                float(number or 0) * factor for number, factor in zip(match.groups(), factors)
            )
    raise ValueError(f"Unknown or invalid delay {value!r}")


def timers(state, name):
    # The order of a JavaScript object: delays written as whole numbers first,
    # shortest first, then named delays as written.
    after = state.get("after", {})
    whole = sorted((d for d in after if str(d).isdigit() and str(int(d)) == str(d)), key=int)
    for delay in [*whole, *(d for d in after if d not in whole)]:
        key = int(delay) if str(delay).isdigit() else delay
        yield f"after:{name}:{key}", delay, {"type": "xstate.after", "stateId": name, "delay": key}
    if "timeout" in state:
        yield f"timeout:{name}", state["timeout"], {"type": "xstate.timeout.state", "stateId": name}


class Effects:
    def __init__(self, machine):
        self.machine = machine
        self.pending: list[OwnedEffect] = []
        self.raised = []

    def append(self, effect: Effect, owner: str | None = None, phase: str = "action") -> None:
        self.pending.append(OwnedEffect(effect, owner, phase))

    def settle(self, *, owned: bool = False) -> list[Effect] | list[OwnedEffect]:
        """Children whose entire lifetime fits inside one turn never start."""
        starts = {}
        skipped: set[int] = set()
        for index, item in enumerate(self.pending):
            effect = item.effect
            if effect.kind == "spawn":
                starts[effect.data["id"]] = index
            elif effect.kind == "stop" and effect.data["id"] in starts:
                skipped.update((starts.pop(effect.data["id"]), index))
        kept = [effect for i, effect in enumerate(self.pending) if i not in skipped]
        # As in JavaScript, children start once everything else in the step is done.
        result = [item for item in kept if item.effect.kind != "spawn"]
        result += [item for item in kept if item.effect.kind == "spawn"]
        return result if owned else [item.effect for item in result]

    def delay(self, value, scope):
        if isinstance(value, str):
            value = self.machine.delays.get(
                value, self.machine.config.get("delays", {}).get(value, value)
            )
        return milliseconds(resolve(value, scope))

    def enter(self, state, name, invokes, scope):
        for key, invoke in invokes.items():
            data = {"id": key, "src": invoke["src"], "input": resolve(invoke.get("input"), scope)}
            if "timeout" in invoke:
                data["timeout"] = self.delay(invoke["timeout"], scope)
            if "onSnapshot" in invoke or invoke.get("syncSnapshot"):
                data["syncSnapshot"] = True
            if "registryKey" in invoke:
                data["registryKey"] = invoke["registryKey"]
            self.append(Effect("spawn", data), name, "enter")
        for key, delay, event in timers(state, name):
            self.append(
                Effect(
                    "schedule",
                    {"id": key, "delay": self.delay(delay, scope), "event": event, "to": "#_self"},
                ),
                name,
                "enter",
            )

    # As in JavaScript, a state that is exited cancels its timers, then runs
    # its exit actions, then stops its children.
    def cancel_timers(self, state, name):
        for key, _, _ in timers(state, name):
            self.append(Effect("cancel", {"id": key}), name, "exit")

    def stop_children(self, name, invokes):
        for key in invokes:
            self.append(Effect("stop", {"id": key}), name, "exit")

    def apply(self, result, scope, state_id):
        context = scope.context
        if not result:
            return context
        if isinstance(result, dict) and "type" not in result:
            if "context" in result:
                context = update(context, resolve(result["context"], scope))
            actions = many(result.get("actions")) + many(result.get("effects"))
        else:
            actions = many(result)
        for action in actions:
            if isinstance(action, Effect):
                kind, data = action.kind, action.data
            else:
                data = {"type": action} if isinstance(action, str) or callable(action) else action
                name = data["type"]
                if isinstance(name, str) and name.startswith("@xstate."):
                    kind = name[8:]
                    data = {k: v for k, v in data.items() if k != "type"}
                    if kind not in {"raise", "emit", "log", "assign", "cancel"}:
                        raise ValueError(f"Unsupported built-in action {name!r}")
                else:
                    kind = "action"
            if kind == "assign":
                context = update(
                    context, resolve(data["context"], Scope(context, scope.event, scope.input))
                )
            elif kind == "raise":
                event = as_event(data["event"])
                if data.get("delay") is None:
                    self.raised.append(event)
                else:
                    self.append(
                        Effect(
                            "schedule",
                            {
                                "event": event,
                                "id": data.get("id"),
                                "delay": self.delay(data["delay"], scope),
                                "to": "#_self",
                            },
                        ),
                        state_id,
                    )
            elif kind == "action":
                args, kwargs = arguments(data)
                self.append(
                    Effect(
                        "action",
                        {
                            "type": data["type"],
                            "stateId": state_id,
                            "args": args,
                            "kwargs": kwargs,
                        },
                    ),
                    state_id,
                )
            else:
                self.append(Effect(kind, data), state_id)
        return self.machine._context(context) if self.machine.pydantic else context
