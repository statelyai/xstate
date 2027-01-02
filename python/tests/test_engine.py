import json

import pytest

from xstate import Effect, Machine


def test_settle_raised_events_after_always_and_choice():
    machine = Machine(
        {
            "initial": "branch",
            "states": {
                "branch": {"type": "choice", "choice": lambda s: {"target": "routing"}},
                "routing": {
                    "entry": {"effects": [Effect("raise", {"event": "accept"})]},
                    "always": {"target": "review"},
                },
                "review": {"on": {"accept": {"target": "ok"}}},
                "ok": {
                    "type": "final",
                    "entry": {"context": {"value": "accepted"}},
                    "output": lambda s: s.context["value"],
                },
            },
            "output": lambda s: s.output.upper(),
            "exit": {"context": {"value": "cleared"}},
        }
    )
    snapshot, effects = machine.initial()
    assert (snapshot.status, snapshot.output, snapshot.context) == (
        "done",
        "ACCEPTED",
        {"value": "cleared"},
    )
    assert not effects
    assert machine.transition(snapshot, "accept")[0] is snapshot


def test_input_lifetime_and_reentry_effect_order():
    machine = Machine(
        {
            "id": "app",
            "initial": {"target": "open", "input": 1},
            "states": {
                "open": {
                    "tags": ["ready"],
                    "entry": lambda scope, enq: enq("started", scope.input),
                    "exit": lambda scope, enq: enq("ended", scope.input),
                    "on": {
                        "change": {"target": "open", "input": 2},
                        "restart": {"target": "open", "input": 3, "reenter": True},
                        "close": {"target": "closed"},
                    },
                },
                "closed": {},
            },
        }
    )
    start, effects = machine.initial()
    assert start.has_tag("ready")
    assert effects[0].data["args"][0] == 1
    same, effects = machine.transition(start, "change")
    assert same.inputs == {"app.open": 1}
    assert not effects
    updated, effects = machine.transition(same, "restart")
    assert [(e.data["type"], e.data["args"][0]) for e in effects] == [
        ("ended", 1),
        ("started", 3),
    ]
    assert not machine.transition(updated, "close")[0].inputs
    assert start.inputs == {"app.open": 1}


@pytest.mark.parametrize(("history", "expected"), [("shallow", "a"), ("deep", "b")])
def test_restore_history(history, expected):
    machine = Machine(
        {
            "initial": "online",
            "states": {
                "online": {
                    "initial": "flow",
                    "states": {
                        "flow": {
                            "initial": "a",
                            "states": {"a": {"on": {"next": {"target": "b"}}}, "b": {}},
                        },
                        "memory": {"type": "history", "history": history, "target": "flow"},
                    },
                    "on": {"disconnect": {"target": "offline"}},
                },
                "offline": {"on": {"resume": {"target": "online.memory"}}},
            },
        }
    )
    snapshot = machine.run(["next", "disconnect"])
    restored = machine.restore(json.loads(json.dumps(snapshot.to_dict())))
    assert machine.transition(restored, "resume")[0].value == {"online": {"flow": expected}}


def test_parallel_output_after_checkpoint():
    def region(key):
        return {
            "initial": "working",
            "states": {
                "working": {"on": {key: {"target": "ok"}}},
                "ok": {"type": "final", "output": lambda s: s.event["type"]},
            },
        }

    machine = Machine(
        {"type": "parallel", "states": {"left": region("PAY"), "right": region("SHIP")}}
    )
    snapshot = machine.run(["PAY"])
    assert snapshot.status == "active"
    final, _ = machine.transition(machine.restore(snapshot.to_dict()), "SHIP")
    assert final.status == "done"
    # As in JavaScript: a parallel machine has no output unless it declares one.
    assert final.output is None


def test_region_preempts_ancestor_only_when_exit_sets_overlap():
    machine = Machine(
        {
            "initial": "live",
            "states": {
                "live": {
                    "type": "parallel",
                    "on": {"cancel": {"target": "off"}, "edit": {"target": "off"}},
                    "states": {
                        "a": {},
                        "b": {
                            "initial": "idle",
                            "states": {
                                "idle": {
                                    "on": {
                                        "cancel": {"target": "pending"},
                                        "edit": {"context": {"edited": True}},
                                    }
                                },
                                "pending": {},
                            },
                        },
                    },
                },
                "off": {},
            },
        }
    )
    assert machine.run(["cancel"]).value == {"live": {"a": {}, "b": "pending"}}
    edited = machine.run(["edit"])
    assert edited.value == "off"
    assert edited.context == {"edited": True}


def test_multi_target_and_route_in_one_region():
    machine = Machine(
        {
            "initial": "idle",
            "states": {
                "idle": {"on": {"go": {"target": ["live.a.on", "live.b.on"]}}},
                "live": {
                    "type": "parallel",
                    "states": {
                        "a": {
                            "initial": "off",
                            "states": {"off": {"id": "reset", "route": True}, "on": {}},
                        },
                        "b": {"initial": "off", "states": {"off": {}, "on": {}}},
                    },
                },
            },
        }
    )
    snapshot = machine.run(["go", {"type": "xstate.route", "to": "#reset"}])
    assert snapshot.value == {"live": {"a": "off", "b": "on"}}


def test_timer_and_invoke_read_entry_update_and_cleanup():
    machine = Machine(
        {
            "id": "upload",
            "initial": "pending",
            "states": {
                "pending": {
                    "entry": {"context": {"size": 5}},
                    "invoke": {
                        "src": "send",
                        "input": lambda s: s.context["size"],
                        "onDone": {"target": "done"},
                    },
                    "timeout": "PT1M",
                    "onTimeout": {"target": "done"},
                    "after": {"retry": {"target": "done"}},
                },
                "done": {},
            },
        },
        delays={"retry": lambda s: s.context["size"] * 100},
    )
    snapshot, effects = machine.initial()
    # Timers are set as the state is entered and children start last, as in JavaScript.
    assert [e.data["delay"] for e in effects[:2]] == [500, 60000]
    assert effects[2].data == {"id": "upload.pending:0", "input": 5, "src": "send"}
    for event in [
        effects[0].data["event"],
        effects[1].data["event"],
        {"type": "xstate.done.actor", "actorId": "upload.pending:0"},
    ]:
        done, cleanup = machine.transition(snapshot, event)
        assert done.value == "done"
        assert {e.data["id"] for e in cleanup} == {e.data["id"] for e in effects}


def test_json_choice_assign_and_builtin_guards():
    machine = Machine.from_json(
        {
            "initial": "route",
            "states": {
                "route": {
                    "type": "choice",
                    "choice": [
                        {
                            "when": {"type": "@xstate.stateIn", "params": {"stateId": "#route"}},
                            "target": "active",
                        },
                        {"target": "error"},
                    ],
                },
                "active": {
                    "entry": [
                        {"type": "@xstate.assign", "context": {"total": 3}},
                        {"type": "track", "params": 42},
                    ]
                },
                "error": {},
            },
        },
        actions={"track": lambda *_: None},
    )
    snapshot, effects = machine.initial()
    assert snapshot.value == "active"
    assert snapshot.context == {"total": 3}
    assert effects[0].data["args"] == (42,)


def test_decline_and_reject_and_wildcard():
    machine = Machine(
        {
            "initial": "idle",
            "on": {"save": {"target": ".done"}, "quit": {"target": ".done"}},
            "states": {
                "idle": {
                    "on": {
                        "quit": None,
                        "save": lambda scope, enq: None,
                        "edit.*": {"context": {"edit": 1}},
                        "cancel": {"reject": [{"type": "blocked"}]},
                    }
                },
                "done": {},
            },
        }
    )
    start, _ = machine.initial()
    assert start.can("save")
    assert not start.can("quit")
    assert not start.can("cancel")
    assert machine.run(["edit.field"]).context == {"edit": 1}
    assert machine.transition(start, "unknown")[0] is start
    assert machine.transition(start, "cancel")[1][0].data["event"]["rejections"] == [
        {"source": "idle", "reasons": [{"type": "blocked"}]}
    ]


def test_validate_targets_and_iteration_limit():
    with pytest.raises(ValueError, match="Unknown target"):
        Machine({"on": {"event": {"target": "unknown"}}})
    with pytest.raises(ValueError, match="Conflicting"):
        Machine(
            {"initial": "a", "states": {"a": {}, "b": {}}, "on": {"go": {"target": [".a", ".b"]}}}
        )
    with pytest.raises(RuntimeError, match="maxIterations"):
        Machine({"always": {}, "options": {"maxIterations": 2}}).initial()


def test_transient_invokes_never_start():
    machine = Machine(
        {
            "initial": "transient",
            "states": {
                "transient": {"invoke": {"src": "job"}, "always": {"target": "stable"}},
                "stable": {"invoke": {"src": "next"}},
            },
        }
    )
    snapshot, effects = machine.initial()
    assert snapshot.value == "stable"
    assert [(e.kind, e.data.get("src")) for e in effects] == [("spawn", "next")]


def test_region_acceptance_and_rejection_are_independent():
    machine = Machine(
        {
            "type": "parallel",
            "states": {
                "a": {"on": {"save": {"reject": [{"type": "offline"}]}}},
                "b": {"on": {"save": {"context": {"saved": True}}}},
            },
        }
    )
    start, _ = machine.initial()
    assert start.can("save")
    assert start.check("save") == {
        "status": "partial",
        "rejections": [{"source": "a", "reasons": [{"type": "offline"}]}],
    }
    snapshot, effects = machine.transition(start, "save")
    assert snapshot.context == {"saved": True}
    assert effects[0].data["event"]["type"] == "xstate.rejection"


def test_invalid_postcondition_and_invariant():
    machine = Machine(
        {
            "context": {"amount": 0},
            "invariants": {"positive": lambda s: s.context["amount"] >= 0},
            "on": {
                "increment": {
                    "context": {"amount": 5},
                    "ensures": {
                        "plus_one": lambda before, after, event: (
                            after.context["amount"] == before.context["amount"] + 1
                        )
                    },
                },
                "debit": {"context": {"amount": -1}},
            },
        }
    )
    with pytest.raises(ValueError, match="plus_one"):
        machine.run(["increment"])
    with pytest.raises(ValueError, match="positive"):
        machine.run(["debit"])


def test_error_recovers_in_failing_region_only():
    def fail(scope, enq):
        raise LookupError("order")

    def region():
        return {
            "initial": "working",
            "states": {
                "working": {
                    "onError": lambda s, enq: {
                        "target": "failed",
                        "context": {"reason": str(s.event["error"])},
                    }
                },
                "failed": {},
            },
        }

    left, right = region(), region()
    right["states"]["working"]["on"] = {"check": fail}
    machine = Machine({"type": "parallel", "states": {"left": left, "right": right}})
    with pytest.raises(LookupError, match="order"):
        machine.run(["check"])
    after, _ = machine._engine.transition_live(machine.initial()[0], {"type": "check"})
    assert after.context == {"reason": "order"}
    assert after.value == {"left": "working", "right": "failed"}


def test_failed_entry_discards_transition_and_queued_effects():
    def fail(scope, enq):
        raise RuntimeError("offline")

    machine = Machine(
        {
            "initial": "ready",
            "onError": {"target": ".failed"},
            "states": {
                "ready": {
                    "on": {
                        "start": {
                            "target": "sending",
                            "context": {"sent": True},
                            "actions": ["log"],
                        }
                    }
                },
                "sending": {"entry": fail},
                "failed": {},
            },
        }
    )
    snapshot, effects = machine._engine.transition_live(machine.initial()[0], {"type": "start"})
    assert snapshot.value == "failed"
    assert snapshot.context == {}
    assert not effects


def test_returned_builtin_action_keeps_enqueued_effects():
    def update(scope, enq):
        enq.raise_event("finish")
        return {"type": "@xstate.assign", "context": {"assigned": True}}

    machine = Machine(
        {
            "initial": "active",
            "states": {
                "active": {"on": {"go": update, "finish": {"target": "done"}}},
                "done": {"type": "final"},
            },
        }
    )
    result = machine.run(["go"])
    assert result.status == "done"
    assert result.context == {"assigned": True}


def test_history_default_must_stay_inside_its_parent():
    with pytest.raises(ValueError, match="History target must stay inside"):
        Machine(
            {
                "initial": "flow",
                "states": {
                    "flow": {
                        "initial": "active",
                        "states": {
                            "active": {},
                            "memory": {
                                "type": "history",
                                "history": "deep",
                                "target": "#outside",
                            },
                        },
                    },
                    "outside": {"id": "outside"},
                },
            }
        )


def test_atomic_reentry_inside_parallel_keeps_sibling_region():
    machine = Machine(
        {
            "type": "parallel",
            "states": {
                "left": {"on": {"restart": {"target": "left", "reenter": True}}},
                "right": {
                    "initial": "idle",
                    "states": {
                        "idle": {"on": {"advance": {"target": "ready"}}},
                        "ready": {},
                    },
                },
            },
        }
    )
    assert machine.run(["advance", "restart"]).value == {
        "left": {},
        "right": "ready",
    }


def test_stale_done_event_cannot_finish_replacement_activation():
    def replace(scope, enq):
        enq.raise_event("replace")

    machine = Machine(
        {
            "initial": "idle",
            "states": {
                "idle": {"on": {"go": {"target": "phase.complete"}}},
                "phase": {
                    "id": "phase",
                    "initial": "waiting",
                    "on": {
                        "replace": {
                            "target": "#phase.waiting",
                            "reenter": True,
                        }
                    },
                    "onDone": {"target": "success"},
                    "states": {
                        "waiting": {},
                        "complete": {"type": "final", "entry": replace},
                    },
                },
                "success": {"type": "final"},
            },
        }
    )
    result = machine.run(["go"])
    assert result.value == {"phase": "waiting"}
    assert result.status == "active"


def test_parallel_assignments_include_targetless_transition_in_document_order():
    """Python equivalent of SCION targetless-transition/test3."""

    def region(name, update):
        first, second = name + "1", name + "2"
        return {
            "initial": first,
            "states": {
                first: {"on": {"foo": {"target": second, "context": update}}},
                second: {},
            },
        }

    def finish(scope, enq):
        if scope.context["i"] == 100:
            return {"target": "done"}

    machine = Machine(
        {
            "context": {"i": 1},
            "initial": "p",
            "states": {
                "p": {
                    "type": "parallel",
                    "states": {
                        "a": region("a", lambda s: {"i": s.context["i"] * 2}),
                        "b": region("b", lambda s: {"i": s.context["i"] ** 3}),
                        "c": {"on": {"foo": {"context": lambda s: {"i": s.context["i"] - 3}}}},
                    },
                    "on": {"bar": {"context": lambda s: {"i": s.context["i"] * 20}}},
                    "always": finish,
                },
                "done": {},
            },
        }
    )
    after_foo = machine.run(["foo"])
    assert after_foo.value == {"p": {"a": "a2", "b": "b2", "c": {}}}
    assert after_foo.context == {"i": 5}
    after_bar, _ = machine.transition(after_foo, "bar")
    assert after_bar.value == "done"
    assert after_bar.context == {"i": 100}


def test_parallel_history_target_restores_both_regions():
    def region():
        return {
            "initial": "idle",
            "states": {"idle": {"on": {"go": {"target": "busy"}}}, "busy": {}},
        }

    machine = Machine(
        {
            "type": "parallel",
            "on": {"resume": {"target": ".memory"}},
            "states": {
                "left": region(),
                "right": region(),
                "memory": {"history": "deep", "target": ["left.busy", "right.busy"]},
            },
        }
    )
    assert machine.run(["resume"]).value == {"left": "busy", "right": "busy"}


@pytest.mark.parametrize("reset", [False, True])
def test_parallel_region_completion_after_local_reset(reset):
    def complete(scope, enq):
        if reset:
            enq.raise_event("reset")

    machine = Machine(
        {
            "type": "parallel",
            "on": {"reset": {"target": ".work.idle"}},
            "states": {
                "work": {
                    "initial": "idle",
                    "states": {
                        "idle": {"on": {"finish": {"target": "complete"}}},
                        "complete": {"type": "final", "entry": complete},
                        "accepted": {},
                    },
                    "onDone": {"target": ".accepted"},
                },
                "other": {},
            },
        }
    )
    result = machine.run(["finish"])
    assert result.value == {"work": "idle" if reset else "accepted", "other": {}}


@pytest.mark.parametrize("target", [".work", ".work.idle"])
def test_parallel_region_input_and_timer_lifetime(target):
    machine = Machine(
        {
            "id": "p",
            "type": "parallel",
            "on": {"reset": {"target": target, "input": {"n": 2}}},
            "states": {
                "work": {
                    "initial": "idle",
                    "after": {100: {"target": ".expired"}},
                    "states": {"idle": {}, "expired": {}},
                },
                "sibling": {"entry": lambda scope, enq: enq("start_sibling")},
            },
        }
    )
    start, _ = machine.initial()
    result, effects = machine.transition(start, "reset")
    # As in JavaScript, targeting an active region does not restart it: its
    # timer keeps running, and input goes only to a state that is entered.
    assert result.inputs == ({} if target == ".work" else {"p.work.idle": {"n": 2}})
    assert not effects


@pytest.mark.parametrize(
    ("target", "expected"),
    [
        ("#app.signedOut", "signedOut"),
        ("#app.session.form.filled", {"session": {"form": "filled", "auth": "signedIn"}}),
    ],
)
def test_atomic_self_target_does_not_reenter_after_sibling_region_exits_it(target, expected):
    def log(name):
        return lambda s: {"log": [*s.context["log"], name]}

    machine = Machine(
        {
            "id": "app",
            "context": {"log": []},
            "initial": "session",
            "states": {
                "session": {
                    "type": "parallel",
                    "states": {
                        "form": {
                            "initial": "empty",
                            "states": {
                                "empty": {
                                    "tags": ["editing"],
                                    "on": {"logout": {"target": "empty", "context": log("form")}},
                                },
                                "filled": {},
                            },
                        },
                        "auth": {
                            "initial": "signedIn",
                            "states": {
                                "signedIn": {
                                    "tags": ["authenticated"],
                                    "on": {"logout": {"target": target, "context": log("auth")}},
                                },
                            },
                        },
                    },
                },
                "signedOut": {"tags": ["anonymous"], "on": {"login": {"target": "session"}}},
            },
        }
    )
    result = machine.run(["logout"])
    assert result.value == expected
    assert result.context == {"log": ["form", "auth"]}
    if expected == "signedOut":
        assert sorted(result.tags) == ["anonymous"]
        result, _ = machine.transition(result, "login")
        assert result.value == {"session": {"form": "empty", "auth": "signedIn"}}
        assert sorted(result.tags) == ["authenticated", "editing"]


FORK = {
    "initial": "a",
    "states": {
        "a": {"on": {"go": {"target": "fk"}}},
        "fk": {"type": "fork", "target": ["p.l.b", "p.r.y"]},
        "p": {
            "type": "parallel",
            "states": {
                "l": {"initial": "a", "states": {"a": {}, "b": {}}},
                "r": {"initial": "x", "states": {"x": {}, "y": {}}},
                "s": {"initial": "m", "states": {"m": {}}},
            },
        },
    },
}


def test_a_fork_enters_one_state_in_each_region():
    machine = Machine.from_json(FORK)
    state, _ = machine.transition(machine.initial()[0], "go")
    assert state.value == {"p": {"l": "b", "r": "y", "s": "m"}}


@pytest.mark.parametrize(
    "fork",
    [
        {"type": "fork", "target": ["p.l.b"]},
        {"type": "fork", "target": "p.l.b"},
        {"type": "fork", "target": ["p.l.a", "p.l.b"]},
        {"type": "fork", "target": ["p.l.b", "p.r.y"], "entry": []},
    ],
)
def test_a_fork_needs_targets_in_different_regions_and_no_behavior(fork):
    with pytest.raises(ValueError):
        Machine.from_json({**FORK, "states": {**FORK["states"], "fk": fork}})


def joined(**changes):
    states = {
        "p": {
            "type": "parallel",
            "states": {
                "l": {"initial": "a", "states": {"a": {"on": {"L": {"target": "#j"}}}}},
                "r": {
                    "initial": "a",
                    "states": {
                        "a": {"on": {"R": {"target": "b"}}},
                        "b": {"always": {"target": "#j"}, "on": {"R": {"target": "a"}}},
                    },
                },
            },
        },
        "j": {"id": "j", "type": "join", "target": "end"},
        "end": {},
    }
    return {"initial": "p", "states": {**states, **changes}}


def test_a_join_is_taken_once_every_region_is_ready():
    machine = Machine.from_json(joined())
    state, _ = machine.transition(machine.initial()[0], "L")
    assert state.value == {"p": {"l": "j", "r": "a"}}
    held, _ = machine.transition(machine.initial()[0], "R")
    assert held.value == {"p": {"l": "a", "r": "b"}}
    assert machine.transition(held, "L")[0].value == "end"
    assert machine.transition(state, "R")[0].value == "end"
    # A waiting region is part of the value, so a snapshot keeps it.
    restored = machine.restore(json.loads(json.dumps(state.to_dict())))
    assert machine.transition(restored, "R")[0].value == "end"


@pytest.mark.parametrize(
    "changes",
    [
        {"j": {"id": "j", "type": "join"}},
        {"j": {"id": "j", "type": "join", "target": "end", "entry": []}},
        {"j": {"id": "j", "type": "join", "target": ["end", "p"]}},
        {"end": {"on": {"X": {"target": "#j"}}}},
        {"other": {"initial": "j2", "states": {"j2": {"type": "join", "target": "#j"}}}},
    ],
)
def test_join_rules(changes):
    with pytest.raises(ValueError):
        Machine.from_json(joined(**changes))


def test_a_function_cannot_return_a_join():
    config = joined()
    config["states"]["p"]["states"]["l"]["states"]["a"]["on"]["L"] = lambda s, enq: {"target": "#j"}
    config["states"]["p"]["states"]["l"]["states"]["a"]["on"]["L2"] = {"target": "#j"}
    machine = Machine(config)
    with pytest.raises(ValueError, match="join"):
        machine.transition(machine.initial()[0], "L")
