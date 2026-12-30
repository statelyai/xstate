"""State tree and target resolution. Paths use keys, never state IDs."""

from __future__ import annotations

import re
from itertools import combinations
from typing import Any

Path = tuple[str, ...]


def many(value: Any) -> list:
    if value is None:
        return []
    return value if isinstance(value, list) else [value]


def ancestors(path: Path):
    for i in range(len(path), -1, -1):
        yield path[:i]


def under(path: Path, parent: Path) -> bool:
    return path[: len(parent)] == parent


def split_path(target: str) -> Path:
    return tuple(re.split(r"(?<!\\)\.", target))


class Chart:
    def __init__(self, config: dict):
        self.nodes: dict[Path, dict] = {}
        self.ids: dict[str, Path] = {}
        self.names: dict[Path, str] = {}
        self.children: dict[Path, list[Path]] = {}
        self.kind: dict[Path, str] = {}
        self.invokes: dict[Path, dict[str, dict[str, Any]]] = {}
        self.defaults: dict[Path, tuple[Path, dict]] = {}
        self._index((), config, config.get("id", ""))
        self.order = {p: i for i, p in enumerate(self.nodes)}
        for path, state in self.nodes.items():
            self._validate(path, state)

    def _index(self, path: Path, state: dict, implicit: str):
        if not isinstance(state, dict) or not isinstance(state.get("states", {}), dict):
            raise TypeError(f"Expected state object at {implicit!r}")
        name = state.get("id", implicit)
        if not isinstance(name, str) or (not name and (path or "id" in state)):
            raise ValueError(f"Invalid state id at {implicit!r}")
        if name in self.ids:
            raise ValueError(f"Duplicate state id {name!r}")
        self.nodes[path] = state
        self.names[path] = name
        self.ids[name] = path
        kind = state.get("type", "compound" if state.get("states") else "atomic")
        self.kind[path] = "history" if state.get("history") else kind
        self.children[path] = []
        self.invokes[path] = {}
        for index, invoke in enumerate(many(state.get("invoke"))):
            if not isinstance(invoke, dict) or "src" not in invoke:
                raise ValueError(f"Missing invoke.src at {name!r}")
            key = invoke.get("id", f"{name}:{index}")
            if key in self.invokes[path]:
                raise ValueError(f"Duplicate invocation {key!r}")
            self.invokes[path][key] = invoke
        for key, child in state.get("states", {}).items():
            if not isinstance(key, str) or not key:
                raise ValueError(f"Invalid state key {key!r}")
            subpath = (*path, key)
            if len(split_path(key)) != 1:
                raise ValueError(f"Escape literal dots in state key {key!r}")
            self._index(subpath, child, f"{implicit}.{key}" if implicit else key)
            # History and fork states are never rested in, so they are not children.
            if self.kind[subpath] not in ("history", "fork"):
                self.children[path].append(subpath)

    def _validate(self, path: Path, state: dict):
        name, kind = self.names[path], self.kind[path]
        if kind not in {"atomic", "compound", "parallel", "final", "choice", "history", "fork"}:
            raise ValueError(f"Unknown state type {kind!r} at {name!r}")
        if kind == "compound":
            initial = state.get("initial")
            initial = {"target": initial} if isinstance(initial, str) else initial
            key = initial.get("target") if isinstance(initial, dict) else None
            if (
                not isinstance(initial, dict)
                or not isinstance(key, str)
                or (*path, key) not in self.nodes
            ):
                raise ValueError(f"Missing or invalid initial state at {name!r}")
            self.defaults[path] = ((*path, key), initial)
        elif "initial" in state or (kind != "parallel" and state.get("states")):
            raise ValueError(f"Invalid initial or child states on {kind} state {name!r}")
        if kind == "history":
            if not path or not state.get("target"):
                raise ValueError(f"Missing history target at {name!r}")
            targets = self.targets(path, state["target"])
            if any(target == path[:-1] or not under(target, path[:-1]) for target in targets):
                raise ValueError(f"History target must stay inside {self.names[path[:-1]]!r}")
        if kind == "fork":
            targets = state.get("target")
            if not path or not isinstance(targets, list) or len(targets) < 2:
                raise ValueError(f"A fork needs a list of at least two targets at {name!r}")
            if self.kind[path[:-1]] == "parallel":
                raise ValueError(f"The fork {name!r} cannot be a region of a parallel state")
            if state.keys() - {"type", "target", "id", "description", "meta", "order"}:
                raise ValueError(f"A fork cannot declare behavior at {name!r}")
            # `targets` refuses two targets that are not in different regions.
            self.targets(path, targets)
        if kind == "choice":
            choice = state.get("choice")
            if isinstance(choice, list):
                for i, branch in enumerate(choice):
                    if "when" not in branch and i != len(choice) - 1:
                        raise ValueError(f"Choice fallback must be last at {name!r}")
                    self.targets(path, branch.get("target"))
            elif not callable(choice):
                raise ValueError(f"Expected choice function at {name!r}")
            if state.keys() & {
                "invoke",
                "after",
                "on",
                "entry",
                "exit",
                "always",
                "onDone",
                "timeout",
                "onTimeout",
                "history",
                "target",
                "output",
            }:
                raise ValueError(f"Invalid choice state {name!r}")
        elif "choice" in state:
            raise ValueError(f"Expected type 'choice' at {name!r}")
        transitions = []
        for field in ("on", "after"):
            if not isinstance(state.get(field, {}), dict):
                raise TypeError(f"Expected object at {name!r}.{field}")
            transitions.extend(state.get(field, {}).values())
        transitions.append(state.get("always"))
        for owner in [state, *self.invokes[path].values()]:
            if "timeout" in owner and "onTimeout" not in owner:
                raise ValueError(f"Missing onTimeout at {name!r}")
            transitions.extend(
                owner.get(k)
                for k in ("onDone", "onError", "onTimeout", "onSnapshot", "onRejection")
            )
        for options in transitions:
            for option in many(options):
                if isinstance(option, str):
                    self.targets(path, option)
                elif isinstance(option, dict):
                    if "target" in option:
                        self.targets(path, option["target"])
                elif not callable(option):
                    raise TypeError(f"Invalid transition at {name!r}")

    def resolve(self, source: Path, target: str) -> Path:
        if not isinstance(target, str) or not target:
            raise ValueError(f"Expected nonempty target at {self.names[source]!r}")
        if target.startswith("#"):
            if target == "#" or target[1:] not in self.ids:
                raise ValueError(f"Unknown state id {target!r}")
            return self.ids[target[1:]]
        path = (
            source + split_path(target[1:])
            if target.startswith(".")
            else source[:-1] + split_path(target)
        )
        if path not in self.nodes:
            raise ValueError(f"Unknown target {target!r} at {self.names[source]!r}")
        return path

    def targets(self, source: Path, target) -> list[Path]:
        paths = [self.resolve(source, t) for t in many(target)]
        if not paths:
            raise ValueError(f"Empty target at {self.names[source]!r}")
        for a, b in combinations(paths, 2):
            shared = next(parent for parent in ancestors(a) if under(b, parent))
            if shared in (a, b) or self.kind[shared] != "parallel":
                raise ValueError(f"Conflicting targets {target!r} at {self.names[source]!r}")
        return paths

    def active(self, value: str | dict[str, Any]) -> set[Path]:
        active = set()

        def walk(path, part):
            active.add(path)
            if not self.children[path] and part == {}:
                return
            if isinstance(part, str):
                part = {part: {}}
            if not isinstance(part, dict):
                raise TypeError(f"Invalid state value {value!r}")
            children = {(*path, k) for k in part}
            expected = set(self.children[path])
            if self.kind[path] == "parallel":
                valid = children == expected
            else:
                valid = len(children) == 1 and children <= expected
            if not valid:
                raise ValueError(f"Invalid state value {value!r}")
            for key, child in part.items():
                walk((*path, key), child)

        walk((), value)
        return active

    def value(self, active: set[Path], path: Path = ()) -> str | dict:
        if self.kind[path] == "compound":
            child = next(c for c in self.children[path] if c in active)
            if not self.children[child]:
                return child[-1]
            return {child[-1]: self.value(active, child)}
        return {c[-1]: self.value(active, c) for c in self.children[path]}

    def tags(self, active: set[Path]) -> frozenset[str]:
        return frozenset(t for p in active for t in many(self.nodes[p].get("tags")))
