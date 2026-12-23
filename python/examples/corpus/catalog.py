"""Discover machines without importing other examples when running a single module."""

from collections.abc import Iterator
from importlib import import_module
from pathlib import Path

from .case import Case

ROOT = Path(__file__).parent


def machines() -> Iterator[tuple[str, Path, tuple[Case, ...]]]:
    for path in sorted(ROOT.glob("*/*.py")):
        if path.name.startswith("_"):
            continue
        group = path.parent.name
        module = import_module(f".{group}.{path.stem}", __package__)
        yield group.replace("_", "-"), path.relative_to(ROOT), module.cases


def collections() -> dict[str, list[Case]]:
    result: dict[str, list[Case]] = {}
    for group, _, cases in machines():
        result.setdefault(group, []).extend(cases)
    return result
