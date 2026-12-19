"""Expose a transition callback result.

Run with python -m examples.corpus.statesman.finish_results
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "stopping",
        "states": {
            "stopping": state(on={"finish": transition("starting", context={"results": [31337]})}),
            "starting": state(),
        },
    }
)

cases = (
    Case(
        "finish-results",
        "Expose a transition callback result",
        "https://github.com/opsani/statesman/blob/e898d36eeb5c67a71ee2614c54a2482fd9178f6c/statesman_test.py#L328-L356",
        "Follow the explicit transition target starting. Store the fixture's result list on the snapshot because queued action return values are ignored.",
        machine,
        [("finish", "starting", {"results": [31337]})],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
