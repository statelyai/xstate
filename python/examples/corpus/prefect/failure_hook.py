"""Notify Slack after retries run out.

Run with python -m examples.corpus.prefect.failure_hook
"""

from xstate import state
from xstate import transition as go

from ..case import Case
from ._helpers import _flow

machine = _flow(
    "Running",
    {
        "Running": state(on={"error": go("AwaitingRetry")}),
        "AwaitingRetry": state(on={"retry": go("Retrying")}),
        "Retrying": state(on={"error": go("Failed")}),
        "Failed": state(type="final", entry={"context": {"notified": True}}),
    },
    notified=False,
)

cases = (
    Case(
        "failure-hook",
        "Notify Slack after retries run out",
        "https://github.com/PrefectHQ/prefect/blob/d205e38bcb0603b0e3e78f6da060bacfd5d2aace/docs/v3/how-to-guides/workflows/state-change-hooks.mdx#L26-L62",
        "The failure hook runs after the final failed attempt. A flag records the notification instead of contacting Slack.",
        machine,
        [
            ("error", "AwaitingRetry", {"notified": False}),
            ("retry", "Retrying"),
            ("error", "Failed", {"notified": True}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
