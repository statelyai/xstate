"""Replay SCION's original XML/JSON pairs with Python actors."""

import json
import os
from pathlib import Path

import pytest

from xstate import Actor, SimulatedClock

if not os.getenv("SCXML_TESTS"):
    pytest.skip("Set SCXML_TESTS to the SCION test directory", allow_module_level=True)

ROOT = Path(os.environ["SCXML_TESTS"])
CASES = {
    p.relative_to(ROOT).with_suffix("").as_posix(): p
    for p in sorted(ROOT.glob("*/*.json"))
    if p.with_suffix(".scxml").exists()
}


def test_corpus_inventory():
    assert len(CASES) == 316
    assert sum(name.startswith("w3c-ecma/") for name in CASES) == 189


def leaves(value):
    if isinstance(value, str):
        return [value.replace(r"\.", ".")]
    return [leaf for name, sub in value.items() for leaf in leaves(sub or name)]


def check_manual_outcome(case, logs):
    if case == "w3c-ecma/test230.txml":
        original = [(label, value) for child, label, value in logs if not child]
        forwarded = [(label, value) for child, label, value in logs if child]
        assert len(original) == 7 and original == forwarded
    elif case == "w3c-ecma/test250.txml":
        assert [value for child, _, value in logs if child] == ["Exiting sub01", "Exiting sub0"]
    elif case == "w3c-ecma/test307.txml":
        assert len(logs) == 4 and logs[0][2] == logs[2][2] is None
        assert all("no error" in logs[i][1].lower() for i in (1, 3))
    else:
        pytest.fail(f"Missing manual assertions for {case}")


@pytest.mark.parametrize("case", list(CASES))
def test_scxml(case):
    from scxml_adapter import Session
    from scxml_data import HTTP, parse_xml
    from scxml_http import processor

    path = CASES[case]
    trace = json.loads(path.read_text())
    if case in {"more-parallel/test10", "more-parallel/test10b"}:
        trace = trace["legacySemantics"]
    clock = SimulatedClock()
    xml = path.with_suffix(".scxml").read_text()
    with processor(HTTP in xml) as server:
        session = Session(parse_xml(xml), path.parent, server)
        with Actor(session.machine, clock=clock) as actor:
            replay(actor, clock, case, trace, session.logs)


def replay(actor, clock, case, trace, logs):
    w3c = case.startswith("w3c-ecma/")
    assert actor.snapshot.status != "error", actor.snapshot.error
    if not w3c:
        assert sorted(leaves(actor.snapshot.value)) == sorted(trace["initialConfiguration"])
    for step in trace["events"]:
        clock.advance(step.get("after", 0))
        if actor.snapshot.status == "active":
            actor.send(step["event"]["name"])
        assert actor.snapshot.status != "error", actor.snapshot.error
        if not w3c or actor.snapshot.status != "done":
            assert sorted(leaves(actor.snapshot.value)) == sorted(step["nextConfiguration"])
    if w3c:
        if not trace["events"] and actor.snapshot.status == "active":
            # Self-driving fixtures use timers instead of an external trace.
            clock.advance(30_000)
        assert actor.snapshot.status == "done", actor.snapshot
        if actor.snapshot.value == "final":
            check_manual_outcome(case, logs)
        else:
            assert actor.snapshot.value == "pass", logs
