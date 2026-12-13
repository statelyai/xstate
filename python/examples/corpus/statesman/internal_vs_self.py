"""Compare an internal update with self-reentry.

Run with python -m examples.corpus.statesman.internal_vs_self
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import count

machine = Machine(
    {
        "initial": "stopping",
        "context": {"exits": 0},
        "states": {
            "stopping": state(
                entry=count("entries"),
                exit=count("exits"),
                on={
                    "internal": transition(),
                    "self": transition("stopping", reenter=True),
                },
            ),
        },
    }
)

cases = (
    Case(
        "internal-vs-self",
        "Compare an internal update with self-reentry",
        "https://github.com/opsani/statesman/blob/e898d36eeb5c67a71ee2614c54a2482fd9178f6c/statesman_test.py#L263-L318",
        "Begin in stopping. Count initial entry separately and compare the two transition modes in one trace.",
        machine,
        [
            ("internal", "stopping", {"entries": 1, "exits": 0}),
            ("self", "stopping", {"entries": 2, "exits": 1}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
