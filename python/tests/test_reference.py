"""The shared reference cases: the same JSON, compared step by step with JavaScript.

`conformance/reference` at the repository root holds machines in XState's JSON
format and what the pinned JavaScript package does with them. Every
implementation of XState runs these files. See conformance/README.md.
"""

import json
from pathlib import Path

import pytest

from xstate import Machine

REFERENCE = Path(__file__).parents[2] / "conformance" / "reference"
CASES = json.loads((REFERENCE / "cases.json").read_text())
EXPECTED = json.loads((REFERENCE / "expected.json").read_text())

# Shared cases where Python does not match JavaScript yet, each with the reason.
# A case listed here that starts matching fails, so the list cannot go stale.
KNOWN_DIFFERENCES = {
    "fork": "fork and join states are not implemented",
}


def named(id):
    """An id is the machine's own only if the definition gave it."""
    return None if id is None or id.startswith(("after:", "xstate.")) else id


def describe(effect):
    """One effect in the shared form of conformance/README.md."""
    data = effect.data
    match effect.kind:
        case "action":
            return dict(
                type="action", name=data["type"], params=data["args"][0] if data["args"] else None
            )
        case "emit":
            return dict(type="emit", event=data["event"])
        case "schedule":
            return dict(type="schedule", delay=data["delay"], id=named(data["id"]))
        case "cancel":
            return dict(type="cancel", id=named(data["id"]))
        case "spawn":
            return dict(type="start", id=data["id"])
        case "stop":
            return dict(type="stop", id=data["id"])
    raise AssertionError(f"No shared form for the effect {effect.kind!r}")


def load(case):
    """The names a case lists under `sources` do nothing: only the request is compared."""
    sources = case.get("sources", {})
    return Machine.from_json(
        case["definition"],
        actions={name: lambda *args, **kwargs: None for name in sources.get("actions", [])},
        actors={name: object() for name in sources.get("actors", [])},
    )


def follow(host, effects):
    """The timers that are set and the children that are running after a step."""
    timers, children = list(host[0]), list(host[1])
    for effect in effects:
        data = effect.data
        match effect.kind:
            case "schedule":
                if data["id"] is not None:
                    timers = [timer for timer in timers if timer["id"] != data["id"]]
                timers.append(data)
            case "cancel":
                timers = [timer for timer in timers if timer["id"] != data["id"]]
            case "spawn":
                children.append(data["id"])
            case "stop":
                children = [child for child in children if child != data["id"]]
    return timers, children


def step(entry, host):
    """The name of a step, its event and the host after it, or None if it cannot happen."""
    timers, children = host
    if entry == "@timer":
        if not timers:
            return None
        # The first of the timers with the shortest delay.
        first = min(timers, key=lambda timer: timer["delay"])
        return "@timer", first["event"], ([t for t in timers if t is not first], children)
    if isinstance(entry, str):
        return entry, entry, host
    kind = "done" if "done" in entry else "error" if "error" in entry else None
    if kind is None:
        return entry["type"], entry, host
    id = entry[kind]
    if id not in children:
        return None
    event = {"type": f"xstate.{kind}.actor", "actorId": id}
    event |= {"output": entry.get("output")} if kind == "done" else {"error": entry.get("data")}
    return f"@{kind}:{id}", event, (timers, [child for child in children if child != id])


def record(state, effects):
    return json.loads(
        json.dumps(
            dict(
                effects=[describe(effect) for effect in effects],
                value=state.value,
                context=state.context,
                status=state.status,
                output=state.output,
                tags=sorted(state.tags),
            )
        )
    )


def differences(case, steps):
    """Send every sequence of events and list the steps that differ."""
    found = []
    checked = 0
    machine = load(case)

    def visit(state, effects, prefix, host):
        nonlocal checked
        key = ",".join(prefix)
        checked += 1
        actual = record(state, effects)
        if actual != steps.get(key):
            found.append(f"after [{key}]\n  expected {steps.get(key)}\n  actual   {actual}")
            return
        host = follow(host, effects)
        if len(prefix) == EXPECTED["depth"]:
            return
        # A snapshot that went through JSON has to behave the same.
        state = machine.restore(json.loads(json.dumps(state.to_dict())))
        for entry in case["events"]:
            if (next := step(entry, host)) is not None:
                label, event, after = next
                visit(*machine.transition(state, event), [*prefix, label], after)

    visit(*machine.initial(), [], ([], []))
    return found, checked


def test_the_files_agree():
    assert [case["name"] for case in CASES] == [case["name"] for case in EXPECTED["cases"]]
    assert KNOWN_DIFFERENCES.keys() <= {case["name"] for case in CASES}


@pytest.mark.parametrize(
    "case,steps",
    [
        pytest.param(case, recorded["steps"], id=case["name"])
        for case, recorded in zip(CASES, EXPECTED["cases"], strict=True)
    ],
)
def test_matches_the_javascript_reference(case, steps):
    name = case["name"]
    try:
        found, checked = differences(case, steps)
    except Exception as error:  # a definition that does not load is a difference too
        found, checked = [f"{type(error).__name__}: {error}"], 0
    if name in KNOWN_DIFFERENCES:
        assert found, f"{name!r} now matches. Remove it from KNOWN_DIFFERENCES."
        return
    assert not found, f"{name!r} differs from {EXPECTED['reference']}:\n" + "\n".join(found[:5])
    assert checked == len(steps)
