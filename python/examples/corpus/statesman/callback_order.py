"""Track termination, stopped entry and the after-event hook.

Run with python -m examples.corpus.statesman.callback_order
"""

from xstate import Machine, state, transition

from ..case import Case


def append(label):
    return lambda scope, enq: transition(context={"log": [*scope.context["log"], label]})


def terminal(scope, enq):
    enq.raise_event("after_terminate")
    return transition("stopped", context={"log": [*scope.context["log"], "terminate"]})


machine = Machine(
    {
        "initial": "stopping",
        "context": {"log": []},
        "states": {
            "stopping": state(on={"terminate": terminal}),
            "stopped": state(
                entry=append("enter stopped"),
                on={"after_terminate": append("after terminate")},
            ),
        },
    }
)

cases = (
    Case(
        "callback-order",
        "Track termination, stopped entry and the after-event hook",
        "https://github.com/opsani/statesman/blob/e898d36eeb5c67a71ee2614c54a2482fd9178f6c/statesman_test.py#L1158-L1193",
        "Start at stopping. An internal follow-up event records the after-event hook after the entry handler has run.",
        machine,
        [("terminate", "stopped", {"log": ["terminate", "enter stopped", "after terminate"]})],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
