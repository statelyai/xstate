"""Record the analysis state sequence.

Run with python -m examples.corpus.statesman.analysis_history
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import enter


def remember(scope, enq):
    name = scope.event["state"]
    return transition("." + name, context={"history": [*scope.context["history"], name]})


machine = Machine(
    {
        "context": {"history": []},
        "initial": "ready",
        "on": {"enter": remember},
        "states": {
            key: state()
            for key in (
                "ready",
                "analyzing",
                "awaiting_description",
                "awaiting_measurement",
                "awaiting_adjustment",
                "done",
                "failed",
            )
        },
    }
)


cases = (
    Case(
        "analysis-history",
        "Record the analysis state sequence",
        "https://github.com/opsani/statesman/blob/e898d36eeb5c67a71ee2614c54a2482fd9178f6c/README.md#L675-L705",
        "Store the destination names from direct entry calls. The source history contains full transition objects.",
        machine,
        [
            (enter("analyzing"), "analyzing"),
            (enter("awaiting_measurement"), "awaiting_measurement"),
            (enter("done"), "done"),
            (
                enter("failed"),
                "failed",
                {"history": ["analyzing", "awaiting_measurement", "done", "failed"]},
            ),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
