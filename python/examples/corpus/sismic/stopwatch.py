"""Keep counting during a lap display.

Run with python -m examples.corpus.sismic.stopwatch
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import after


def elapsed(scope, enq):
    return transition(
        "running", reenter=True, context={"elapsed_time": scope.context["elapsed_time"] + 1}
    )


machine = Machine(
    {
        "type": "parallel",
        "context": {"elapsed_time": 0},
        "states": {
            "timer": state(
                initial="stopped",
                on={"reset": transition(context={"elapsed_time": 0})},
                states={
                    "stopped": state(on={"start": transition("running")}),
                    "running": state(on={"stop": transition("stopped")}, after={1000: elapsed}),
                },
            ),
            "display": state(
                initial="actual time",
                states={
                    "actual time": state(on={"split": transition("lap time")}),
                    "lap time": state(on={"split": transition("actual time")}),
                },
            ),
        },
    }
)

running = {"timer": "running", "display": "actual time"}

split = {"timer": "running", "display": "lap time"}


cases = (
    Case(
        "stopwatch",
        "Keep counting during a lap display",
        "https://github.com/AlexandreDecan/sismic/blob/f429973ef3e98d064167762d40195345c677bbf4/docs/examples/stopwatch/stopwatch.yaml#L14-L49",
        "The timer and display operate in parallel. Replay one-second deliveries and omit the periodic GUI refresh.",
        machine,
        [
            ("start", running),
            ("split", split),
            (after("timer.running", 1000), split, {"elapsed_time": 1}),
            ("split", running),
            ("stop", {"timer": "stopped", "display": "actual time"}),
            ("reset", {"timer": "stopped", "display": "actual time"}, {"elapsed_time": 0}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
