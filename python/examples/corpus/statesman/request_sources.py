"""Enforce the optimizer request source list.

Run with python -m examples.corpus.statesman.request_sources
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import record_fields

requests = {
    "request_description": transition("awaiting_description"),
    "request_measurement": record_fields("awaiting_measurement", "metrics"),
    "recommend_adjustments": record_fields("awaiting_adjustment", "adjustments"),
}

machine = Machine(
    {
        "initial": "ready",
        "states": {
            "ready": state(on=requests),
            "analyzing": state(on=requests),
            "awaiting_description": state(),
            "awaiting_measurement": state(),
            "awaiting_adjustment": state(),
        },
    }
)


cases = (
    Case(
        "request-sources",
        "Enforce the optimizer request source list",
        "https://github.com/opsani/statesman/blob/e898d36eeb5c67a71ee2614c54a2482fd9178f6c/README.md#L726-L762",
        "The README queues consecutive requests but only ready and analyzing accept them. Here a second request stays unhandled until an analysis response exists.",
        machine,
        [
            (
                {"type": "request_measurement", "metrics": ["latency"]},
                "awaiting_measurement",
                {"metrics": ["latency"]},
            ),
            ({"type": "recommend_adjustments", "adjustments": ["cpu"]}, "awaiting_measurement"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
