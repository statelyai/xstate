from xstate import Machine, action, send, state, transition
from xstate.system import System


def test_branch_virtual_time_and_effects():
    child = Machine(
        {
            "initial": "waiting",
            "states": {
                "waiting": state(after={100: transition("working")}),
                "working": state(after={20: transition("done", effects=[action("finish")])}),
                "done": state(type="final", output=42),
            },
        }
    )
    machine = Machine(
        {
            "initial": "busy",
            "states": {
                "busy": state(
                    invoke={
                        "id": "job",
                        "src": child,
                        "onDone": lambda s, enq: transition(
                            "ready", context={"result": s.event["output"]}
                        ),
                    },
                    on={"stop": transition("closed")},
                ),
                "ready": state(),
                "closed": state(type="final"),
            },
        }
    )
    start, effects = System.initial(machine)
    assert not effects
    mid, _ = start.advance(110)
    assert mid.snapshot(("job",)).matches("working")
    canceled, _ = mid.send("stop")
    later, effects = canceled.advance(1000)
    assert later.snapshot().matches("closed") and not effects
    end, effects = mid.advance(10)
    assert end.snapshot().context == {"result": 42}
    assert effects[0][0] == ("job",)
    assert effects[0][1].data["type"] == "finish"
    assert start.time == 0 and start.snapshot(("job",)).matches("waiting")


def test_parent_and_child_messages_are_drained():
    child = Machine({"on": {"ping": transition(effects=[send("pong", to="#_parent")])}})
    root = Machine(
        {
            "invoke": {"id": "child", "src": child},
            "on": {
                "start": transition(effects=[send("ping", to="child")]),
                "pong": transition(context={"ok": True}),
            },
        }
    )
    initial, _ = System.initial(root)
    result, effects = initial.send("start")
    assert result.snapshot().context == {"ok": True}
    assert not effects and not initial.snapshot().context


def test_completed_child_is_removed_before_parent_reuses_its_id():
    child = Machine({"type": "final", "output": 1})
    root = Machine(
        {
            "context": {"completions": 0},
            "initial": "running",
            "states": {
                "running": {
                    "invoke": {
                        "id": "job",
                        "src": child,
                        "onDone": lambda s, enq: {
                            "context": {"completions": s.context["completions"] + 1}
                        },
                    },
                    "on": {"restart": {"target": "running", "reenter": True}},
                }
            },
        }
    )
    initial, effects = System.initial(root)
    assert initial.snapshot().context == {"completions": 1}
    assert ("job",) not in initial._actors
    assert not effects
    restarted, effects = initial.send("restart")
    assert restarted.snapshot().context == {"completions": 2}
    assert ("job",) not in restarted._actors
    assert not effects


def test_final_synced_child_sends_completion_without_stale_snapshot():
    child = Machine({"type": "final"})
    root = Machine(
        {
            "initial": "running",
            "states": {
                "running": {
                    "invoke": {
                        "id": "job",
                        "src": child,
                        "syncSnapshot": True,
                        "onSnapshot": {"target": "stale"},
                        "onDone": {"target": "done"},
                    }
                },
                "stale": {},
                "done": {"type": "final"},
            },
        }
    )
    result, _ = System.initial(root)
    assert result.snapshot().value == "done"


def test_invoke_timeout_is_generation_bound_and_canceled_on_completion():
    waiting = Machine({})
    root = Machine(
        {
            "initial": "running",
            "states": {
                "running": {
                    "invoke": {
                        "id": "job",
                        "src": waiting,
                        "timeout": 10,
                        "onTimeout": {"target": "timed-out"},
                    }
                },
                "timed-out": {},
            },
        }
    )
    initial, _ = System.initial(root)
    before, _ = initial.advance(9)
    assert before.snapshot().value == "running"
    timed_out, _ = before.advance(1)
    assert timed_out.snapshot().value == "timed-out"
    assert ("job",) not in timed_out._actors
    assert not timed_out._timers

    completing = Machine(
        {
            "initial": "active",
            "states": {
                "active": {"after": {5: {"target": "done"}}},
                "done": {"type": "final"},
            },
        }
    )
    finishes = Machine(
        {
            "initial": "running",
            "states": {
                "running": {
                    "invoke": {
                        "id": "job",
                        "src": completing,
                        "timeout": 10,
                        "onDone": {"target": "done"},
                        "onTimeout": {"target": "timed-out"},
                    }
                },
                "done": {"type": "final"},
                "timed-out": {},
            },
        }
    )
    finished, _ = System.initial(finishes)[0].advance(10)
    assert finished.snapshot().value == "done"
    assert not finished._timers
