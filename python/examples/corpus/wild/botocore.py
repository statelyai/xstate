"""Botocore waiter budget.

Run with python -m examples.corpus.wild.botocore
"""

from xstate import transition

from ..case import Case
from ._helpers import flow


def poll(scope, enq):
    attempts = scope.context["attempts"] + 1
    result = scope.event["acceptor"]
    if result == "retry":
        result = "failure" if attempts >= 3 else "waiting"
    return transition(result, context={"attempts": attempts})


machine = flow("waiting", {"waiting": {"poll": poll}, "success": {}, "failure": {}}, attempts=0)

cases = (
    Case(
        "botocore",
        "Botocore waiter budget",
        "https://github.com/boto/botocore/blob/6fef750439c40925c6eb527933ebfa1def1fbf05/botocore/waiter.py#L338-L394",
        "Pass in the matched acceptor state. Success on the last allowed attempt wins over exhaustion.",
        machine,
        [
            ({"type": "poll", "acceptor": "retry"}, "waiting"),
            ({"type": "poll", "acceptor": "retry"}, "waiting"),
            ({"type": "poll", "acceptor": "success"}, "success", {"attempts": 3}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
