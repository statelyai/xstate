"""Port of packages/core/test/utils.ts testAll. See tests/upstream/README.md."""

import json
import os
import subprocess
from pathlib import Path

import pytest

from xstate import Actor, Machine

TABLES = {
    p.stem: json.loads(p.read_text()) for p in Path(__file__).with_name("upstream").glob("*.json")
}


@pytest.mark.skipif(
    not os.getenv("XSTATE_JS"), reason="Set XSTATE_JS to the beta.12 package directory"
)
def test_upstream_tables_against_javascript():
    subprocess.run(["node", Path(__file__).with_name("upstream") / "check.cjs"], check=True)


@pytest.mark.parametrize(
    "name,start,events,expected",
    [
        pytest.param(name, start, events, expected, id=f"{name}/{source}/{events}")
        for name, table in TABLES.items()
        for source, start, events, expected in table["cases"]
    ],
)
def test_transition_table(name, start, events, expected):
    machine = Machine(TABLES[name]["machine"])
    initial, _ = machine.initial()
    snapshot = machine.restore({**initial.to_dict(), "value": start})
    for event in events.split(","):
        snapshot, _ = machine.transition(snapshot, event.strip())
    if isinstance(expected, str):
        assert snapshot.matches(expected), snapshot.value
    else:
        assert snapshot.value == expected


def test_example_6_8_history():
    with Actor(Machine(TABLES["examples.6.8"]["machine"])) as actor:
        for event in ("1", "6", "5"):
            actor.send(event)
        assert actor.snapshot.value == {"A": "C"}


@pytest.mark.parametrize("target", ["#bar.qux.quux", "#nope.child", r"#foo\.bar", "#B.bar"])
def test_unknown_id(target):
    with pytest.raises(ValueError, match="Unknown state id"):
        Machine(
            {
                "id": "m",
                "initial": "start",
                "on": {"GO": {"target": target}},
                "states": {
                    "start": {},
                    "bar": {
                        "id": "bar",
                        "initial": "qux",
                        "states": {"qux": {"initial": "quux", "states": {"quux": {}}}},
                    },
                    "stateWithDot": {"id": "foo.bar"},
                    "B": {"id": "B", "initial": "bar", "states": {"bar": {"id": "B_bar"}}},
                },
            }
        )


@pytest.mark.parametrize(
    "target,expected",
    [
        ("#m.foo.bar", {"foo": "bar"}),
        ("#foo.bar", "stateWithDot"),
        (r"#some\.thing", "literal"),
        (r"foo\.bar", r"foo\.bar"),
        ("foo.bar", {"foo": "bar"}),
    ],
)
def test_exact_id_and_path(target, expected):
    machine = Machine(
        {
            "id": "m",
            "initial": "start",
            "states": {
                "start": {"on": {"GO": {"target": target}}},
                "foo": {"id": "foo", "initial": "bar", "states": {"bar": {}}},
                "stateWithDot": {"id": "foo.bar"},
                "literal": {"id": r"some\.thing"},
                r"foo\.bar": {},
            },
        }
    )
    assert machine.run(["GO"]).value == expected


# packages/core/test/parallelConformance.test.ts
def test_parallel_target_preserves_other_regions():
    machine = Machine(
        {
            "id": "p",
            "type": "parallel",
            "on": {"ARCHIVE": {"target": "#p.phase.archive"}, "EDIT": {"target": "#p.mode.edit"}},
            "states": {
                "phase": {"initial": "inquiry", "states": {"inquiry": {}, "archive": {}}},
                "mode": {"initial": "new", "states": {"new": {}, "edit": {}}},
            },
        }
    )
    with Actor(machine) as actor:
        actor.send("EDIT")
        actor.send("ARCHIVE")
        assert actor.snapshot.value == {"phase": "archive", "mode": "edit"}


def test_region_reentry_preserves_sibling_entry_count():
    def count_entry(scope, enq):
        return {"context": {"count": scope.context["count"] + 1}}

    machine = Machine(
        {
            "type": "parallel",
            "context": {"count": 0},
            "states": {
                "region": {
                    "initial": "a",
                    "states": {"a": {}, "b": {}},
                    "on": {"REENTER_A": {"target": ".a", "reenter": True}},
                },
                "sibling": {"entry": count_entry, "initial": "c", "states": {"c": {}, "d": {}}},
            },
        }
    )
    with Actor(machine) as actor:
        assert actor.snapshot.context["count"] == 1
        actor.send("REENTER_A")
        assert actor.snapshot.context["count"] == 1


def test_raised_events_coordinate_regions():
    def show_second(scope, enq):
        enq.raise_event("SHOW_SECOND")

    def show_third(scope, enq):
        enq.raise_event("SHOW_THIRD")

    machine = Machine(
        {
            "type": "parallel",
            "states": {
                "value1": {
                    "initial": "x",
                    "states": {"x": {"on": {"NEXT": show_second}}, "done": {"type": "final"}},
                },
                "value2": {
                    "initial": "hidden",
                    "states": {
                        "hidden": {"on": {"SHOW_SECOND": {"target": "shown"}}},
                        "shown": {"on": {"CONTINUE": show_third}},
                    },
                },
                "value3": {
                    "initial": "hidden",
                    "states": {
                        "hidden": {"on": {"SHOW_THIRD": {"target": "shown"}}},
                        "shown": {"type": "final"},
                    },
                },
            },
        }
    )
    with Actor(machine) as actor:
        actor.send("NEXT")
        assert actor.snapshot.value == {"value1": "x", "value2": "shown", "value3": "hidden"}
        actor.send("CONTINUE")
        assert actor.snapshot.value == {"value1": "x", "value2": "shown", "value3": "shown"}


def test_final_region_ignores_unhandled_events():
    machine = Machine(
        {
            "type": "parallel",
            "states": {
                "regionA": {"type": "final"},
                "regionB": {"initial": "idle", "states": {"idle": {}, "other": {}}},
            },
        }
    )
    with Actor(machine) as actor:
        assert actor.snapshot.value == {"regionA": {}, "regionB": "idle"}
        actor.send("GO")
        assert actor.snapshot.value == {"regionA": {}, "regionB": "idle"}
