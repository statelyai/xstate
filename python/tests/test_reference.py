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


def record(state):
    return json.loads(
        json.dumps(
            dict(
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
    machine = Machine.from_json(case["definition"])

    def visit(state, prefix):
        nonlocal checked
        key = ",".join(prefix)
        checked += 1
        actual = record(state)
        if actual != steps[key]:
            found.append(f"after [{key}]\n  expected {steps[key]}\n  actual   {actual}")
            return
        if len(prefix) == EXPECTED["depth"]:
            return
        # A snapshot that went through JSON has to behave the same.
        state = machine.restore(json.loads(json.dumps(state.to_dict())))
        for event in case["events"]:
            following, _ = machine.transition(state, event)
            visit(following, [*prefix, event])

    initial, _ = machine.initial()
    visit(initial, [])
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
