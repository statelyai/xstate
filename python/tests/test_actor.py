import asyncio
import json
import threading

import pytest

from xstate import Actor, Effect, Machine, SimulatedClock


def test_reentrant_and_prestart_sends_are_fifo():
    trace = []
    machine = Machine(
        {
            "initial": "idle",
            "states": {
                "idle": {"on": {"go": {"target": "busy", "actions": ["queue"]}}},
                "busy": {"on": {"finish": {"target": "done"}}},
                "done": {"type": "final"},
            },
        },
        actions={"queue": lambda: actor.send("finish")},
    )
    actor = Actor(machine)
    actor.send("go")
    actor.subscribe(lambda s: trace.append(s.value), complete=lambda: trace.append("closed"))
    assert actor.start() is actor
    assert trace == ["idle", "busy", "done", "closed"]
    actor.send("go")
    actor.subscribe(complete=lambda: trace.append("late"))
    assert trace[-1] == "late"
    with pytest.raises(RuntimeError):
        actor.start()


def test_emissions_and_unsubscribe():
    machine = Machine(
        {
            "on": {"update": {"effects": [Effect("emit", {"event": {"type": "changed"}})]}},
            "internalEvents": ["secret"],
        }
    )
    events = []
    rejected = []
    with Actor(machine, on_rejected_event=rejected.append) as actor:
        sub = actor.on("*", events.append)
        actor.start().send("update")
        sub.unsubscribe()
        actor.send("update")
        actor.send("xstate.done.actor")
        actor.send("secret")
        assert [r["event"]["type"] for r in rejected] == ["xstate.done.actor", "secret"]
    assert events == [{"type": "changed"}]
    assert actor.snapshot.status == "stopped"


def test_timer_resume_and_cancellation():
    clock = SimulatedClock()
    machine = Machine(
        {
            "initial": "waiting",
            "states": {
                "waiting": {
                    "after": {500: {"target": "ready"}},
                    "on": {"cancel": {"target": "off"}},
                },
                "ready": {"after": {100: {"target": "done"}}},
                "done": {"type": "final"},
                "off": {},
            },
        }
    )
    actor = Actor(machine, clock=clock).start()
    clock.advance(300)
    checkpoint = json.loads(json.dumps(actor.get_persisted_snapshot()))
    actor.send("cancel")
    assert actor.get_persisted_snapshot()["timers"] == []
    clock.advance(50)
    restored = Actor.restore(machine, checkpoint, clock=clock).start()
    clock.advance(149)
    assert restored.snapshot.value == "waiting"
    clock.advance(101)
    assert restored.snapshot.value == "done"
    assert actor.snapshot.value == "off"


def test_checkpoint_embeds_child_and_skips_entry_actions():
    trace = []
    child = Machine(
        {
            "initial": "a",
            "states": {
                "a": {"entry": {"actions": ["enter"]}, "on": {"go": {"target": "b"}}},
                "b": {"on": {"finish": {"target": "c"}}},
                "c": {"type": "final"},
            },
        },
        actions={"enter": lambda: trace.append("entered")},
    )
    machine = Machine(
        {
            "initial": "running",
            "states": {
                "running": {
                    "invoke": {
                        "src": "child",
                        "id": "job",
                        "registryKey": "worker",
                        "onDone": {"target": "success"},
                    },
                    "on": {
                        "begin": {
                            "effects": [Effect("send", {"to": "job", "event": {"type": "go"}})]
                        }
                    },
                },
                "success": {"type": "final"},
            },
        },
        actors={"child": child},
    )
    with Actor(machine) as actor:
        actor.send("begin")
        checkpoint = json.loads(json.dumps(actor.get_persisted_snapshot()))
    assert actor.children == {}
    restored = Actor.restore(machine, checkpoint).start()
    assert trace == ["entered"]
    worker = restored.lookup("worker")
    assert worker is restored.children["job"]
    assert worker.snapshot.value == "b"
    worker.send("finish")
    assert restored.snapshot.status == "done"
    assert restored.lookup("worker") is None


def service_machine(service):
    return Machine(
        {
            "initial": "loading",
            "states": {
                "loading": {
                    "invoke": {
                        "src": "service",
                        "id": "job",
                        "input": 42,
                        "timeout": 500,
                        "onTimeout": {"target": "timeout"},
                        "onError": {"target": "failed"},
                        "onDone": lambda scope, enq: {
                            "target": "success",
                            "context": {"result": scope.event["output"]},
                        },
                    },
                    "on": {"cancel": {"target": "idle"}},
                },
                "idle": {},
                "success": {"type": "final"},
                "failed": {},
                "timeout": {},
            },
            "output": lambda scope: scope.context["result"],
        },
        actors={"service": service},
    )


def test_invocation_error():
    actor = Actor(service_machine(lambda n: n / 0), clock=SimulatedClock()).start()
    assert actor.snapshot.value == "failed"
    assert actor.get_persisted_snapshot()["timers"] == []


def test_async_service_result():
    async def service(n):
        await asyncio.sleep(0)
        return n + 1

    async def run():
        actor = Actor(service_machine(service)).start()
        assert await actor.result(timeout=1) == 43
        assert await actor.result(timeout=1) == 43

    asyncio.run(run())


@pytest.mark.parametrize("exit", ["cancel", "timeout", "stop"])
def test_async_cleanup_and_ignored_late_completion(exit):
    async def run():
        started = asyncio.Event()
        cancelled = asyncio.Event()

        async def service(n):
            started.set()
            try:
                await asyncio.Future()
            except asyncio.CancelledError:
                cancelled.set()
                return "late"

        clock = SimulatedClock()
        actor = Actor(service_machine(service), clock=clock).start()
        await asyncio.wait_for(started.wait(), 1)
        if exit == "cancel":
            actor.send("cancel")
        elif exit == "timeout":
            clock.advance(500)
        else:
            actor.stop()
        await asyncio.wait_for(cancelled.wait(), 1)
        await asyncio.sleep(0)
        assert (
            actor.snapshot.value
            == {"cancel": "idle", "timeout": "timeout", "stop": "loading"}[exit]
        )

    asyncio.run(run())


def test_error_snapshot_and_wait_failures():
    async def run():
        machine = Machine({"on": {"go": {"actions": ["fail"]}}}, actions={"fail": lambda: 1 / 0})
        actor = Actor(machine).start()
        with pytest.raises(TimeoutError):
            await actor.wait_for(lambda s: False, timeout=0.01)
        actor.send("go")
        assert actor.snapshot.status == "error"
        with pytest.raises(ZeroDivisionError):
            await actor.result()

    asyncio.run(run())


def test_callback_messages_cleanup_and_stale_sender():
    from xstate import callback

    log = []
    senders = []

    @callback
    def worker(scope):
        senders.append(scope.send_back)
        scope.receive(lambda e: scope.send_back({"type": "reply", "data": scope.input + e["n"]}))
        return lambda: log.append("cleaned")

    machine = Machine(
        {
            "initial": "busy",
            "states": {
                "busy": {
                    "invoke": {"src": worker, "id": "job", "input": 1},
                    "on": {
                        "ping": {
                            "effects": [
                                Effect("send", {"to": "job", "event": {"type": "question", "n": 2}})
                            ]
                        },
                        "reply": lambda s, enq: {
                            "target": "idle",
                            "context": {"value": s.event["data"]},
                        },
                    },
                },
                "idle": {"on": {"restart": {"target": "busy"}}},
            },
        }
    )
    with Actor(machine) as actor:
        actor.send("ping")
        assert actor.snapshot.context == {"value": 3}
        assert log == ["cleaned"]
        actor.send("restart")
        senders[0]({"type": "reply", "data": 10})
        assert actor.snapshot.value == "busy"
    assert log == ["cleaned", "cleaned"]


def test_wall_clock_timer_can_invoke_async_service():
    async def service(n):
        return 2 * n

    async def run():
        config = service_machine(service).config
        config["initial"] = "delayed"
        config["states"]["delayed"] = {"after": {1: {"target": "loading"}}}
        actor = Actor(Machine(config, actors={"service": service})).start()
        assert await actor.result(timeout=2) == 84

    asyncio.run(run())


def test_child_initialization_error_reaches_parent():
    child = Machine({"context": lambda scope: 1 / 0})
    actor = Actor(service_machine(child), clock=SimulatedClock()).start()
    assert actor.snapshot.value == "failed"


def test_stop_before_task_starts_prevents_execution():
    async def run():
        events = []

        async def service(n):
            events.append(n)

        actor = Actor(service_machine(service)).start()
        actor.stop()
        await asyncio.sleep(0)
        assert events == []

    asyncio.run(run())


@pytest.mark.parametrize("failure", ["transition", "action"])
def test_state_recovers_execution_error(failure):
    def fail():
        raise ValueError("invalid")

    machine = Machine(
        {
            "initial": "active",
            "states": {
                "active": {
                    "on": {
                        "go": (lambda scope, enq: fail())
                        if failure == "transition"
                        else {"actions": [fail]}
                    },
                    "onError": lambda s, enq: {
                        "target": "failed",
                        "context": {"reason": str(s.event["error"])},
                    },
                },
                "failed": {},
            },
        }
    )
    with Actor(machine) as actor:
        actor.send("go")
        assert actor.snapshot.value == "failed"
        assert actor.snapshot.context == {"reason": "invalid"}
        assert actor.snapshot.status == "active"


def test_inline_invocation_checkpoint_retains_remaining_time():
    clock = SimulatedClock()
    child = Machine(
        {
            "initial": "pending",
            "states": {
                "pending": {"after": {10: {"target": "done"}}},
                "done": {"type": "final"},
            },
        }
    )
    machine = Machine(
        {
            "initial": "work",
            "states": {
                "work": {"invoke": {"src": child, "onDone": {"target": "done"}}},
                "done": {"type": "final"},
            },
        }
    )
    with Actor(machine, clock=clock) as actor:
        clock.advance(5)
        checkpoint = json.loads(json.dumps(actor.get_persisted_snapshot()))
    restored = Actor.restore(machine, checkpoint, clock=clock).start()
    clock.advance(5)
    assert restored.snapshot.status == "done"


def test_action_error_recovers_only_its_parallel_region():
    def region(action):
        return {
            "initial": "ok",
            "states": {
                "ok": {"on": {"go": {"actions": [action]}}, "onError": {"target": "failed"}},
                "failed": {},
            },
        }

    machine = Machine(
        {
            "type": "parallel",
            "states": {
                "left": region(lambda: None),
                "right": region(lambda: 1 / 0),
            },
        }
    )
    with Actor(machine) as actor:
        actor.send("go")
        assert actor.snapshot.value == {"left": "ok", "right": "failed"}


@pytest.mark.parametrize("failure", ["action", "handler"])
def test_error_recovery_validates_recovered_context(failure):
    def validate(kind, value):
        if kind == "context" and value["n"] < 0:
            raise ValueError("negative n")

    def fail(*_):
        raise RuntimeError("boom")

    go = {"actions": [fail]} if failure == "action" else fail
    machine = Machine(
        {
            "initial": "ok",
            "context": {"n": 0},
            "states": {
                "ok": {
                    "on": {"go": go},
                    "onError": {"target": "failed", "context": {"n": -1}},
                },
                "failed": {},
            },
        },
        validate=validate,
    )
    with Actor(machine) as actor:
        actor.send("go")
        assert actor.snapshot.status == "error"
        assert str(actor.snapshot.error) == "negative n"
        assert actor.snapshot.context == {"n": 0}


def test_action_error_uses_departed_source_and_reconciles_lifecycle_effects():
    child = Machine({})
    machine = Machine(
        {
            "type": "parallel",
            "states": {
                "left": {
                    "initial": "old",
                    "states": {
                        "old": {
                            "invoke": {"id": "old-job", "src": child},
                            "after": {100: {}},
                            "on": {"go": {"target": "new"}},
                        },
                        "new": {
                            "invoke": {"id": "left-job", "src": child},
                            "after": {10: {}},
                        },
                    },
                },
                "right": {
                    "initial": "old",
                    "states": {
                        "old": {
                            "on": {"go": {"target": "new", "actions": [lambda: 1 / 0]}},
                            "onError": {"target": "failed"},
                        },
                        "new": {
                            "invoke": {"id": "right-job", "src": child},
                            "after": {10: {}},
                        },
                        "failed": {},
                    },
                },
            },
        }
    )
    with Actor(machine, clock=SimulatedClock()) as actor:
        assert "old-job" in actor.children
        actor.send("go")
        assert actor.snapshot.value == {"left": "new", "right": "failed"}
        assert set(actor.children) == {"left-job"}
        timers = actor.get_persisted_snapshot()["timers"]
        assert [timer["id"] for timer in timers] == ["after:left.new:10"]


def test_stream_self_exit_finishes_generator_cleanup():
    async def run():
        closed = asyncio.Event()

        async def stream(_):
            try:
                yield {"type": "leave"}
                await asyncio.Future()
            finally:
                await asyncio.sleep(0)
                closed.set()

        machine = Machine(
            {
                "initial": "active",
                "states": {
                    "active": {
                        "invoke": {"id": "feed", "src": stream},
                        "on": {"leave": {"target": "idle"}},
                    },
                    "idle": {},
                },
            }
        )
        actor = Actor(machine).start()
        await asyncio.wait_for(closed.wait(), 1)
        assert actor.snapshot.value == "idle"

    asyncio.run(run())


def test_coroutine_self_exit_cancels_invocation():
    async def run():
        closed = asyncio.Event()

        async def job(_):
            try:
                actor.send("leave")
                await asyncio.Future()
            finally:
                closed.set()

        machine = Machine(
            {
                "initial": "active",
                "states": {
                    "active": {
                        "invoke": {"id": "job", "src": job},
                        "on": {"leave": {"target": "idle"}},
                    },
                    "idle": {},
                },
            }
        )
        actor = Actor(machine).start()
        await asyncio.wait_for(closed.wait(), 1)
        assert actor.snapshot.value == "idle"

    asyncio.run(run())


def test_stop_from_thread_cancels_running_invocation():
    async def run():
        closed = asyncio.Event()

        async def job(_):
            stopper = threading.Thread(target=actor.stop)
            stopper.start()
            stopper.join()
            try:
                await asyncio.Future()
            finally:
                closed.set()

        actor = Actor(Machine({"invoke": {"id": "job", "src": job}})).start()
        await asyncio.wait_for(closed.wait(), 1)
        assert actor.snapshot.status == "stopped"

    asyncio.run(run())


def test_callback_stopped_during_start_runs_returned_cleanup():
    from xstate import callback

    cleaned = []

    @callback
    def worker(scope):
        actor.stop()
        return lambda: cleaned.append(True)

    machine = Machine({"invoke": {"id": "job", "src": worker}})
    actor = Actor(machine)
    actor.start()
    assert actor.snapshot.status == "stopped"
    assert cleaned == [True]


def test_callback_thread_send_back_drains_on_actor_loop():
    from xstate import callback

    threads = []

    @callback
    def worker(scope):
        thread = threading.Thread(target=lambda: scope.send_back({"type": "ready"}))
        thread.start()
        threads.append(thread)

    machine = Machine(
        {
            "invoke": {"id": "job", "src": worker},
            "on": {"ready": {"context": {"ready": True}}},
        }
    )

    async def run():
        with Actor(machine) as actor:
            await actor.wait_for(lambda snapshot: snapshot.context.get("ready"), timeout=1)
        threads[0].join()

    asyncio.run(run())


def test_stream_and_selector():
    async def numbers(limit):
        for number in range(limit):
            yield {"type": "number", "value": number}

    machine = Machine(
        {
            "context": {"n": 0},
            "invoke": {"src": numbers, "input": 3, "onDone": {"context": {"done": True}}},
            "on": {"number": lambda s, enq: {"context": {"n": s.event["value"]}}},
        }
    )

    async def run():
        with Actor(machine) as actor:
            values = []
            n = actor.select(lambda s: s.context["n"])
            subscription = n.subscribe(values.append)
            await actor.wait_for(lambda s: s.context.get("done"), timeout=1)
            assert values == [1, 2] and n.get() == 2
            subscription.unsubscribe()

    asyncio.run(run())


def test_private_event_patterns_and_emissions():
    from xstate import emit, send, transition

    machine = Machine(
        {
            "internalEvents": ["private.*"],
            "on": {
                "start": transition(effects=[send("private.ready")]),
                "private.ready": transition(effects=[emit("file.saved")]),
            },
        }
    )
    seen = []
    with Actor(machine) as actor:
        actor.on("file.*", seen.append)
        actor.send("private.ready")
        assert not seen
        actor.send("start")
        assert seen == [{"type": "file.saved"}]
