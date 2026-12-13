"""Consume a fixed queue of lifecycle operations.

Run with python -m examples.corpus.statesman.sequence
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import record_fields


def run_next(scope, enq):
    events = scope.context["remaining"]
    if not events:
        return None
    enq.raise_event(events[0])
    return transition(context={"remaining": events[1:]})


machine = Machine(
    {
        "context": {
            "remaining": [
                {"type": "start", "name": "Foo"},
                {"type": "run", "count": 5, "another": "whatever"},
                "stop",
                "terminate",
                "enter_starting",
            ]
        },
        "on": {"next_transition": run_next},
        "initial": "stopped",
        "states": {
            "stopped": state(
                on={
                    "start": record_fields("starting", "name"),
                    "enter_starting": transition("starting"),
                }
            ),
            "starting": state(on={"run": record_fields("running", "count", "another")}),
            "running": state(on={"stop": transition("stopping", context={"reason": "Foo"})}),
            "stopping": state(on={"terminate": transition("stopped")}),
        },
    }
)


cases = (
    Case(
        "sequence",
        "Consume a fixed queue of lifecycle operations",
        "https://github.com/opsani/statesman/blob/e898d36eeb5c67a71ee2614c54a2482fd9178f6c/statesman_test.py#L1355-L1403",
        "Queue event data instead of coroutine objects. Each next_transition advances one item and an exhausted queue stays idle.",
        machine,
        [
            ("next_transition", "starting", {"name": "Foo"}),
            ("next_transition", "running", {"count": 5, "another": "whatever"}),
            ("next_transition", "stopping", {"reason": "Foo"}),
            ("next_transition", "stopped"),
            ("next_transition", "starting", {"remaining": []}),
            ("next_transition", "starting", {"remaining": []}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
