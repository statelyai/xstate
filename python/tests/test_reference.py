"""Cross-runtime checks against the published JavaScript package."""

import json
import os
import subprocess
from itertools import product
from pathlib import Path

import pytest


def cases():
    region = {
        "initial": "off",
        "states": {
            "off": {"on": {"toggle": {"target": "on"}}},
            "on": {"tags": ["enabled"], "on": {"toggle": {"target": "off"}}},
        },
    }
    yield region, ["toggle", "unknown"]
    yield (
        {
            "id": "p",
            "type": "parallel",
            "states": {"left": region, "right": region},
            "on": {
                "LEFT": {"target": "#p.left.on"},
                "RIGHT": {"target": "#p.right.on"},
                "RESET": {"target": "#p.left.off", "reenter": True},
            },
        },
        ["LEFT", "RIGHT", "RESET", "toggle"],
    )
    yield (
        {
            "id": "lights",
            "type": "parallel",
            "states": {"a": region, "b": region, "c": {}},
        },
        ["toggle", "unknown"],
    )
    yield (
        {
            "initial": "idle",
            "states": {
                "idle": {"on": {"start": {"target": "busy"}}},
                "busy": {"always": {"target": "ready"}},
                "ready": {"on": {"result.*": {"target": "end"}, "reset": {"target": "idle"}}},
                "end": {"type": "final", "output": {"ok": True}},
            },
        },
        ["start", "reset", "result.ok"],
    )
    yield (
        {
            "id": "resume",
            "initial": "active",
            "states": {
                "active": {
                    "initial": "inner",
                    "states": {
                        "inner": region,
                        "hist": {"type": "history", "history": "deep", "target": "inner"},
                    },
                    "on": {"pause": {"target": "paused"}},
                },
                "paused": {"on": {"resume": {"target": "active.hist"}}},
            },
        },
        ["toggle", "pause", "resume"],
    )
    yield (
        {
            "id": "order",
            "initial": "pending",
            "context": {"paid": False},
            "states": {
                "pending": {
                    "on": {
                        "pay": {
                            "context": {"paid": True},
                            "actions": [{"type": "@xstate.raise", "event": {"type": "ready"}}],
                        },
                        "ready": {"target": "dispatch"},
                    }
                },
                "dispatch": {
                    "entry": [{"type": "@xstate.assign", "context": {"sent": True}}],
                    "on": {"finish": {"target": "complete"}},
                },
                "complete": {"type": "final", "output": "ok"},
            },
        },
        ["pay", "finish"],
    )
    yield (
        {
            "initial": "first",
            "states": {
                "first": {
                    "on": {
                        "go": [
                            {
                                "guard": {
                                    "type": "@xstate.stateIn",
                                    "params": {"stateId": "#second"},
                                },
                                "target": "last",
                            },
                            {"target": "second"},
                        ]
                    }
                },
                "second": {"id": "second", "on": {"go": {"target": "last"}}},
                "last": {"type": "final"},
            },
        },
        ["go", "skip"],
    )

    yield (
        {
            "initial": "a",
            "states": {
                "a": {"on": {"go": {"target": r"a\.b"}}},
                r"a\.b": {"on": {"reset": {"target": "a"}}},
            },
        },
        ["go", "reset"],
    )
    yield (
        {
            "initial": "a",
            "states": {
                "a": {"on": {"go": {"target": "choose"}}},
                "choose": {"type": "choice", "choice": [{"target": "end"}]},
                "end": {"type": "final", "output": 7},
            },
        },
        ["go", "skip"],
    )
    yield (
        {
            "initial": "a",
            "states": {
                "a": {"on": {"go": {"reject": [{"type": "denied"}]}, "next": {"target": "b"}}},
                "b": {"on": {"reset": {"target": "a"}}},
            },
        },
        ["go", "next", "reset"],
    )
    yield (
        {
            "initial": "a",
            "states": {
                "a": {
                    "on": {"go": {"target": "a", "reenter": True}},
                    "exit": {"type": "@xstate.assign", "context": {"left": True}},
                },
            },
        },
        ["go", "skip"],
    )
    for target in ["#app.signedOut", "#app.session.form.filled"]:
        yield (
            {
                "id": "app",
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
                                        "on": {"logout": {"target": "empty"}},
                                    },
                                    "filled": {},
                                },
                            },
                            "auth": {
                                "initial": "signedIn",
                                "states": {
                                    "signedIn": {
                                        "tags": ["authenticated"],
                                        "on": {"logout": {"target": target}},
                                    },
                                },
                            },
                        },
                    },
                    "signedOut": {"tags": ["anonymous"], "on": {"login": {"target": "session"}}},
                },
            },
            ["logout", "login"],
        )


def bundles():
    return [
        {"definition": definition, "traces": list(product(events, repeat=4))}
        for definition, events in cases()
    ]


@pytest.mark.skipif(
    not os.getenv("XSTATE_JS"), reason="Set XSTATE_JS to the beta.12 package directory"
)
def test_beta_reference():
    from xstate import Machine

    fixtures = bundles()
    result = subprocess.run(
        ["node", str(Path(__file__).with_name("reference.cjs"))],
        input=json.dumps(fixtures),
        text=True,
        capture_output=True,
    )
    assert result.returncode == 0, result.stderr
    for case, results in zip(fixtures, json.loads(result.stdout), strict=True):
        machine = Machine.from_json(case["definition"])
        for events, trace in zip(case["traces"], results, strict=True):
            state, _ = machine.initial()
            for index, expected in enumerate(trace):
                if index:
                    state, _ = machine.transition(state, events[index - 1])
                actual = dict(
                    value=state.value,
                    context=state.context,
                    status=state.status,
                    output=state.output,
                    tags=sorted(state.tags),
                )
                assert actual == expected, (case["definition"], events[:index])
                state = machine.restore(json.loads(json.dumps(state.to_dict())))
