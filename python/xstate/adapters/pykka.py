"""Run an XState actor in a Pykka mailbox."""

from typing import Any

from pykka import ThreadingActor

from ..actor import Actor
from ..machine import Machine


class PykkaMachine(ThreadingActor):
    def __init__(self, machine: Machine, *, input: Any = None, checkpoint: dict | None = None):
        super().__init__()
        self.actor = (
            Actor(machine, input=input)
            if checkpoint is None
            else Actor.restore(machine, checkpoint)
        )

    def on_start(self) -> None:
        self.actor.start()

    def on_receive(self, message: str | dict) -> dict:
        self.actor.send(message)
        return self.snapshot()

    def snapshot(self) -> dict:
        return self.actor.snapshot.to_dict()

    def checkpoint(self) -> dict:
        return self.actor.get_persisted_snapshot()

    def on_stop(self) -> None:
        self.actor.stop()

    def on_failure(self, *args: Any) -> None:
        self.actor.stop()
