"""One independently replayable scenario."""

import json
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any

from xstate import Machine, Snapshot

Step = tuple[str | dict, str | dict] | tuple[str | dict, str | dict, dict]


@dataclass(frozen=True)
class Case:
    slug: str
    title: str
    source: str
    notes: str
    machine: Machine
    steps: list[Step]
    input: Any = None

    def trace(self, *, restore: bool = False) -> Iterator[Snapshot]:
        snapshot, _ = self.machine.initial(self.input)
        yield snapshot
        for index, (event, value, *context) in enumerate(self.steps, 1):
            if restore:
                saved = json.loads(json.dumps(snapshot.to_dict(), allow_nan=False))
                snapshot = self.machine.restore(saved)
            snapshot, _ = self.machine.transition(snapshot, event)
            if snapshot.value != value:
                raise AssertionError(
                    f"{self.slug} step {index} {event!r}: expected {value!r}, got {snapshot.value!r}"
                )
            for key, expected in (context[0] if context else {}).items():
                if key not in snapshot.context or snapshot.context[key] != expected:
                    raise AssertionError(
                        f"{self.slug} step {index}: expected {key}={expected!r}, got {snapshot.context!r}"
                    )
            yield snapshot

    def run(self) -> Snapshot:
        return list(self.trace())[-1]
