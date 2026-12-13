"""Classify HTTP failures before retrying.

Run with python -m examples.corpus.prefect.http_retry
"""

from xstate import state
from xstate import transition as go

from ..case import Case
from ._helpers import _flow


def _retry(scope, enq):
    if scope.event["error"] in (401, 404, "connection") or scope.context["retried"]:
        return go("Failed")
    return go("AwaitingRetry", context={"retried": True})


machine = _flow(
    "Running",
    {
        "Running": state(on={"failure": _retry, "success": go("Completed")}),
        "AwaitingRetry": state(on={"retry": go("Running")}),
        "Completed": state(type="final"),
        "Failed": state(type="final"),
    },
    retried=False,
)

cases = (
    Case(
        "http-retry",
        "Classify HTTP failures before retrying",
        "https://github.com/PrefectHQ/prefect/blob/d205e38bcb0603b0e3e78f6da060bacfd5d2aace/docs/v3/how-to-guides/workflows/retries.mdx#L101-L137",
        "The task skips retries for 401, 404 and connection errors. Other failures allow one retry.",
        machine,
        [
            ({"type": "failure", "error": 503}, "AwaitingRetry", {"retried": True}),
            ("retry", "Running"),
            ({"type": "failure", "error": 503}, "Failed"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
