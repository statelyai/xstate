"""Load XState MachineJSON without evaluating source text."""

from __future__ import annotations

import json
from typing import Any

from ._effects import arguments

_NODE = set(
    """id key type initial states on onDone onError after always choice route
invoke entry exit meta description tags input timeout onTimeout history target output context""".split()
)
_ROOT = set("version actions guards actors delays schemas internalEvents @exprLang".split())
_TRANSITION = set(
    "target matches context actions guard description reenter meta input reject".split()
)
_INVOKE = set(
    "id src input onDone onError onSnapshot onRejection timeout onTimeout registryKey".split()
)
_BUILTINS = {
    "@xstate.raise": "event",
    "@xstate.emit": "event",
    "@xstate.log": "args",
    "@xstate.cancel": "id",
    "@xstate.assign": "context",
}


def _object(value: Any, path: str, keys: set[str] | None = None) -> dict:
    if not isinstance(value, dict):
        raise ValueError(f"{path}: expected an object")
    if keys is not None and (unknown := value.keys() - keys):
        raise ValueError(f"{path}: unknown field {sorted(unknown)[0]!r}")
    return value


def _items(value: Any) -> list:
    return value if isinstance(value, list) else [value]


def _data(value: Any, path: str = "") -> None:
    if isinstance(value, dict):
        for key, child in value.items():
            if key in ("@code", "@expr"):
                raise ValueError(
                    f"{path}/{key}: replace executable expressions with named Python sources"
                )
            _data(child, f"{path}/{key}")
    elif isinstance(value, list):
        for i, item in enumerate(value):
            _data(item, f"{path}/{i}")


def _bind_alias(ref: dict, target: Any, path: str) -> Any:
    fields = {"params", "args", "kwargs"}
    supplied = fields & ref.keys()
    if not supplied:
        return target
    if (
        not isinstance(target, dict)
        or fields & target.keys()
        or str(target.get("type")).startswith("@xstate.")
    ):
        raise ValueError(f"{path}: ambiguous arguments for alias {ref['type']!r}")
    return target | {key: ref[key] for key in supplied}


def load_definition(
    definition: str | bytes | dict[str, Any], sources: dict[str, Any]
) -> dict[str, Any]:
    raw = (
        definition
        if isinstance(definition, (str, bytes))
        else json.dumps(definition, allow_nan=False)
    )
    root = _object(json.loads(raw), "/")
    _data(root)
    if "version" in root and not root.get("id"):
        raise ValueError("/version requires a machine id")
    if root.get("actors"):
        raise ValueError("/actors: supply named implementations through actors=")
    delays = {
        key: value["duration"] if isinstance(value, dict) else value
        for key, value in _object(root.get("delays", {}), "/delays").items()
    }
    sources["delays"] = delays | (sources.get("delays") or {})

    def guard(ref: Any, path: str, seen: tuple = ()) -> dict:
        name = _object(ref, path).get("type")
        if not isinstance(name, str) or name in seen:
            raise ValueError(f"{path}: invalid or cyclic guard {name!r}")
        arguments(ref)
        if name == "@xstate.not":
            params = _object(ref.get("params"), path)
            params["guard"] = guard(params.get("guard"), path + "/params/guard", seen)
        elif name == "@xstate.stateIn":
            if not isinstance(ref.get("params", {}).get("stateId"), str):
                raise ValueError(f"{path}: missing stateId")
        elif name not in (sources.get("guards") or {}):
            if name not in root.get("guards", {}):
                raise ValueError(f"{path}: missing guard {name!r}")
            target = _bind_alias(ref, root["guards"][name]["when"], path)
            return guard(target, path, (*seen, name))
        return ref

    def actions(values: Any, path: str, seen: tuple = ()) -> list:
        result = []
        for action in _items(values):
            name = _object(action, path).get("type")
            if not isinstance(name, str) or name in seen:
                raise ValueError(f"{path}: invalid or cyclic action {name!r}")
            arguments(action)
            if name in _BUILTINS:
                if _BUILTINS[name] not in action:
                    raise ValueError(f"{path}: {name} requires {_BUILTINS[name]}")
            elif name not in (sources.get("actions") or {}):
                if name not in root.get("actions", {}):
                    raise ValueError(f"{path}: missing action {name!r}")
                target = _bind_alias(action, root["actions"][name], path)
                result.extend(actions(target, path, (*seen, name)))
                continue
            result.append(action)
        return result

    def transitions(values: Any, path: str) -> None:
        for branch in _items(values):
            _object(branch, path, _TRANSITION)
            if "guard" in branch:
                branch["guard"] = guard(branch["guard"], path + "/guard")
            if "actions" in branch:
                branch["actions"] = actions(branch["actions"], path + "/actions")
            if "reject" in branch:
                reasons = branch["reject"]
                if (
                    not isinstance(reasons, list)
                    or not reasons
                    or any(
                        not isinstance(r, dict) or not isinstance(r.get("type"), str)
                        for r in reasons
                    )
                    or branch.keys() & {"target", "actions", "context", "reenter", "input"}
                ):
                    raise ValueError(f"{path}: invalid rejection")

    def node(state: dict, path: str) -> None:
        _object(state, path or "/", _NODE if path else _NODE | _ROOT)
        for key in ("entry", "exit"):
            if key in state:
                state[key] = actions(state[key], f"{path}/{key}")
        for key in ("after", "on"):
            for name, value in _object(state.get(key, {}), f"{path}/{key}").items():
                transitions(value, f"{path}/{key}/{name}")
        for key in ("always", "onDone", "onError", "onTimeout"):
            if key in state:
                transitions(state[key], f"{path}/{key}")
        for inv in _items(state.get("invoke", [])):
            _object(inv, path + "/invoke", _INVOKE)
            if inv.get("src") not in (sources.get("actors") or {}):
                raise ValueError(f"{path}/invoke: missing actor {inv.get('src')!r}")
            for key, value in inv.items():
                if key.startswith("on"):
                    transitions(value, f"{path}/invoke/{key}")
        for branch in state.get("choice", []):
            if "when" in branch:
                branch["when"] = guard(branch["when"], path + "/choice/when")
            if "actions" in branch:
                branch["actions"] = actions(branch["actions"], path + "/choice/actions")
        route = state.get("route")
        if isinstance(route, dict) and "guard" in route:
            route["guard"] = guard(route["guard"], path + "/route/guard")
        for key, child in _object(state.get("states", {}), path + "/states").items():
            node(child, f"{path}/states/{key}")

    node(root, "")
    return root
