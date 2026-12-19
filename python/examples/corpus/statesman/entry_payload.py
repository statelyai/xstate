"""Deliver parameters to a state entry handler.

Run with python -m examples.corpus.statesman.entry_payload
"""

from xstate import Machine, state, transition

from ..case import Case


def named_entry(scope, enq):
    return transition(context={"args": [scope.event["count"], scope.event["foo"]]})


machine = Machine(
    {
        "initial": "starting",
        "states": {
            "starting": state(on={"enter": transition("stopping")}),
            "stopping": state(entry=named_entry),
        },
    }
)

cases = (
    Case(
        "entry-payload",
        "Deliver parameters to a state entry handler",
        "https://github.com/opsani/statesman/blob/e898d36eeb5c67a71ee2614c54a2482fd9178f6c/statesman_test.py#L248-L260",
        "Expose the positional count and keyword value in context when stopping begins. The source asserts them inside the callback.",
        machine,
        [({"type": "enter", "count": 1234, "foo": "Bar"}, "stopping", {"args": [1234, "Bar"]})],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
