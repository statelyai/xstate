"""Check that every reachable shipped order has been paid for."""

from pathlib import Path

from xstate import Machine
from xstate.testing import shortest_paths

order = Machine.from_json(Path(__file__).with_suffix(".json").read_bytes())
for path in shortest_paths(order, ["cancel", "pay", "ship"]):
    if path.snapshot.matches("shipped"):
        assert path.snapshot.context["paid"], path.events
    print([event["type"] for event in path.events], path.snapshot.value)
