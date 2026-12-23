"""Stop evaluating guards at the first refusal.

Run with python -m examples.corpus.statesman.guard_order
"""

from xstate import Machine, state, transition

from ..case import Case


def finish(scope, enq):
    for index, result in enumerate(scope.event["guards"], start=1):
        if result is False:
            return transition(context={"checked": index})
    return transition("stopping", context={"checked": len(scope.event["guards"])})


machine = Machine(
    {
        "initial": "starting",
        "states": {
            "starting": state(on={"finish": finish}),
            "stopping": state(),
        },
    }
)

cases = (
    Case(
        "guard-order",
        "Stop evaluating guards at the first refusal",
        "https://github.com/opsani/statesman/blob/e898d36eeb5c67a71ee2614c54a2482fd9178f6c/statesman_test.py#L987-L998",
        "Provide the guard outcomes in the event. A targetless patch records how many ran, and a second attempt demonstrates success.",
        machine,
        [
            ({"type": "finish", "guards": [False, True]}, "starting", {"checked": 1}),
            ({"type": "finish", "guards": [True, True]}, "stopping", {"checked": 2}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
