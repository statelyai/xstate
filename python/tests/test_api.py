import json
from pathlib import Path

import pytest

from xstate import Actor, Machine, action, emit, raise_event, state, transition
from xstate.testing import shortest_paths


def test_order_paths_replay():
    raw = (Path(__file__).parents[1] / "examples/order.json").read_bytes()
    machine = Machine.from_json(raw)
    assert json.loads(machine.to_json()) == json.loads(raw)
    paths = list(shortest_paths(machine, ["cancel", "pay", "ship"]))
    assert [p.snapshot.value for p in paths] == ["pending", "canceled", "packing", "shipped"]
    for path in paths:
        assert machine.run(path.events) == path.snapshot
    with pytest.raises(RuntimeError, match="exceeded"):
        list(shortest_paths(machine, ["pay"], limit=1))


def test_json_named_sources_and_context_order():
    config = {
        "context": {"n": 0},
        "on": {
            "add": [
                {
                    "guard": {"type": "enabled", "params": {"limit": 5}},
                    "context": {"n": 1},
                    "actions": [
                        {"type": "@xstate.assign", "context": {"n": 2}},
                        {"type": "record", "params": {"key": "n"}},
                    ],
                }
            ]
        },
    }
    calls = []
    machine = Machine.from_json(
        config,
        guards={"enabled": lambda *, limit: limit > 0},
        actions={"record": lambda *, key: calls.append(key)},
    )
    config["context"]["n"] = 20
    initial, _ = machine.initial()
    assert initial.can("add") and initial.check("add") == {"status": "accepted"}
    assert machine.run(["add"]).context == {"n": 2}
    assert not calls
    with Actor(machine) as actor:
        actor.send("add")
        assert actor.snapshot.status == "active"
    assert calls == ["n"]
    assert not machine.provide(guards={"enabled": lambda *, limit: False}).initial()[0].can("add")


@pytest.mark.parametrize(
    "config,match",
    [
        ({"on": {"go": "other"}}, "/on/go"),
        ({"on": {"go": {"cond": True}}}, "cond"),
        ({"states": {"a": {"entry": {"type": "mail"}}}, "initial": "a"}, "missing action"),
        ({"context": {"secret": {"@code": "danger()"}}}, "/context/secret/@code"),
        ({"invoke": {"src": "absent"}}, "missing actor"),
        (
            {
                "on": {
                    "go": {
                        "guard": {"type": "@xstate.not", "params": {"guard": {"type": "missing"}}}
                    }
                }
            },
            "missing guard",
        ),
        ({"on": {"go": {"reject": []}}}, "rejection"),
        ({"version": "1"}, "requires"),
    ],
)
def test_json_invalid(config, match):
    with pytest.raises(ValueError, match=match):
        Machine.from_json(config)


def test_pure_branches_and_effect_order():
    calls = []
    machine = Machine(
        {
            "id": "work",
            "initial": "idle",
            "states": {
                "idle": state(
                    on={
                        "start": transition(
                            "busy", effects=[action("record", "start"), raise_event("finish")]
                        )
                    }
                ),
                "busy": state(on={"finish": transition("done", effects=[emit("complete")])}),
                "done": state(type="final", output=12),
            },
        },
        actions={"record": calls.append},
    )
    before, _ = machine.initial()
    after, effects = machine.transition(before, "start")
    assert before.matches("#work.idle") and after.output == 12
    assert [effect.kind for effect in effects] == ["action", "emit"]
    assert calls == []
    with Actor(machine) as actor:
        actor.on("complete", lambda e: calls.append(e["type"]))
        actor.send("start")
    assert calls == ["start", "complete"]


def test_validation_and_restore():
    def validate(kind, value):
        if kind == "event" and "count" not in value:
            raise ValueError("missing count")

    machine = Machine(
        {"id": "m", "version": "1", "initial": "a", "states": {"a": {}}}, validate=validate
    )
    before, _ = machine.initial()
    with pytest.raises(ValueError, match="count"):
        before.can("add")
    for patch in ({"version": "0"}, {"value": "missing"}, {"status": "unknown"}, {"context": None}):
        with pytest.raises(ValueError):
            machine.restore(before.to_dict() | patch)


def test_failed_invocation_is_local_to_its_region():
    def region(invoke):
        return {
            "initial": "a",
            "states": {
                "a": {"invoke": invoke, "onError": {"target": "b"}},
                "b": {},
            },
        }

    machine = Machine(
        {
            "type": "parallel",
            "states": {
                "left": region({"id": "job", "src": "work"}),
                "right": region([]),
            },
        }
    )
    result = machine.run([{"type": "xstate.error.actor", "actorId": "job", "error": "failed"}])
    assert result.value == {"left": "b", "right": "a"}


def test_literal_dots_in_keys():
    key = r"a\.b"
    machine = Machine(
        {
            "initial": "start",
            "states": {
                "start": state(on={"go": transition(key)}),
                key: state(),
            },
        }
    )
    result = machine.run(["go"])
    assert result.value == key and result.matches("#" + key)
    with pytest.raises(ValueError):
        Machine({"initial": "a.b", "states": {"a.b": {}}})


def test_readme_examples():
    import re

    readme = (Path(__file__).parents[1] / "README.md").read_text()
    examples = re.findall(r"```python\n(.*?)```", readme, re.S)
    assert examples
    for code in examples:
        exec(code, {})
