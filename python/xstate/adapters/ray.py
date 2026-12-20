"""One machine per Ray actor, with serialized event handling."""

from typing import Any

import ray

from ..actor import Actor
from ..machine import Machine


class _RayMachine:
    def __init__(self, machine: Machine, *, input: Any = None, checkpoint: dict | None = None):
        self.actor = (
            Actor(machine, input=input)
            if checkpoint is None
            else Actor.restore(machine, checkpoint)
        )
        self.actor.start()

    async def send(self, event: str | dict) -> dict:
        self.actor.send(event)
        return self.actor.snapshot.to_dict()

    async def snapshot(self) -> dict:
        return self.actor.snapshot.to_dict()

    async def checkpoint(self) -> dict:
        return self.actor.get_persisted_snapshot()

    async def stop(self) -> None:
        self.actor.stop()


RayMachine = ray.remote(_RayMachine).options(max_concurrency=1)
