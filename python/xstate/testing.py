"""Explore stable machine snapshots with explicit representative events."""

import json
from collections import deque
from collections.abc import Callable, Hashable, Iterable, Iterator
from dataclasses import dataclass
from typing import Generic

from .machine import Machine
from .model import C, E, InputT, OutputT, Snapshot


@dataclass(frozen=True)
class Path(Generic[C, E, OutputT]):
    events: tuple[E, ...]
    snapshot: Snapshot[C, E, OutputT]


def _key(snapshot: Snapshot) -> str:
    return json.dumps(snapshot.to_dict(), sort_keys=True, allow_nan=False)


def shortest_paths(
    machine: Machine[C, E, InputT, OutputT],
    events: Iterable[E],
    *,
    input: InputT | None = None,
    key: Callable[[Snapshot[C, E, OutputT]], Hashable] = _key,
    limit: int = 10000,
) -> Iterator[Path[C, E, OutputT]]:
    """Yield the first trace to each distinct snapshot, in breadth-first order."""
    cases = tuple(events)
    initial, _ = machine.initial(input)
    pending: deque[Path[C, E, OutputT]] = deque([Path((), initial)])
    seen = {key(initial)}
    if limit < 1:
        raise ValueError("limit must be positive")
    while pending:
        path = pending.popleft()
        yield path
        if path.snapshot.status != "active":
            continue
        for event in cases:
            state, _ = machine.transition(path.snapshot, event)
            identity = key(state)
            if identity in seen:
                continue
            if len(seen) >= limit:
                raise RuntimeError(f"Exploration exceeded {limit} distinct snapshots")
            seen.add(identity)
            pending.append(Path((*path.events, event), state))
