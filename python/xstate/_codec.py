"""Translate Python records to the data used on actor and checkpoint boundaries."""

from __future__ import annotations

from collections.abc import Hashable, Mapping, Sequence
from dataclasses import fields, is_dataclass, replace
from functools import lru_cache
from types import UnionType
from typing import Any, TypeGuard, TypeVar, Union, cast, get_args, get_origin, get_type_hints

T = TypeVar("T")


def is_object(value: object) -> TypeGuard[dict[str, Any]]:
    return isinstance(value, dict)


def is_array(value: object) -> TypeGuard[list[Any]]:
    return isinstance(value, list)


def is_sequence(value: object) -> TypeGuard[Sequence[Any]]:
    return isinstance(value, (tuple, list))


def is_mapping(value: object) -> TypeGuard[Mapping[Any, Any]]:
    return isinstance(value, Mapping)


def encode(value: Any) -> Any:
    if is_dataclass(value) and not isinstance(value, type):
        return {f.name: encode(getattr(value, f.name)) for f in fields(value) if f.init}
    if is_object(value):
        return {k: encode(v) for k, v in value.items()}
    if is_sequence(value):
        return [encode(item) for item in value]
    return value


@lru_cache(maxsize=128)
def _adapter(cls: type[Any]) -> Any:
    from pydantic import TypeAdapter

    return TypeAdapter(cls)


def decode(cls: type[T] | None, data: Any, *, validate: bool = False) -> T:
    if cls is None:
        return cast(T, data)
    if validate:
        import json

        return cast(
            T, _adapter(cast(Hashable, cls)).validate_json(json.dumps(encode(data)), strict=True)
        )
    return cast(T, _record(cls, data))


@lru_cache(maxsize=128)
def _hints(cls: type[Any]) -> dict[str, Any]:
    return get_type_hints(cls)


def _record(cls: Any, data: Any) -> Any:
    if data is None or cls is Any:
        return data
    args = get_args(cls)
    origin = get_origin(cls)
    if origin in (Union, UnionType) and len(args) == 2 and type(None) in args:
        return _record(next(arg for arg in args if arg is not type(None)), data)
    if origin is list and args:
        return [_record(args[0], v) for v in data]
    if origin is dict and args:
        return {k: _record(args[1], v) for k, v in data.items()}
    if isinstance(cls, type) and is_dataclass(cls) and is_object(data):
        hints = _hints(cls)
        return cls(**{k: _record(hints.get(k, Any), v) for k, v in data.items()})
    return data


def update(context: Any, patch: Any) -> Any:
    if is_dataclass(context) and not isinstance(context, type):
        if isinstance(patch, type(context)):
            return patch
        hints = _hints(type(context))
        return replace(context, **{k: _record(hints.get(k, Any), v) for k, v in patch.items()})
    return context | patch
