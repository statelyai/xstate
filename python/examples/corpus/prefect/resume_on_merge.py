"""Reschedule a failed run after a merge.

Run with python -m examples.corpus.prefect.resume_on_merge
"""

from xstate import state
from xstate import transition as go

from ..case import Case
from ._helpers import _flow

machine = _flow(
    "Running",
    {
        "Running": state(on={"config.error": go("Failed"), "ok": go("Completed")}),
        "Failed": state(
            on={
                "github.pull_request.closed": lambda s, enq: (
                    go("Scheduled")
                    if s.event["merged"] and s.event["resource"].startswith("prefect.flow-run.")
                    else None
                )
            }
        ),
        "Scheduled": state(on={"dispatch": go("Running")}),
        "Completed": state(type="final"),
    },
)

cases = (
    Case(
        "resume-on-merge",
        "Reschedule a failed run after a merge",
        "https://github.com/PrefectHQ/prefect/blob/d205e38bcb0603b0e3e78f6da060bacfd5d2aace/examples/resume_flow_run_on_pr_merge.py#L61-L98",
        "The automation requires a merged PR and a flow-run resource. Events stand in for GitHub and the Prefect scheduler.",
        machine,
        [
            ("config.error", "Failed"),
            (
                {"type": "github.pull_request.closed", "merged": True, "resource": "github.pr.8"},
                "Failed",
            ),
            (
                {
                    "type": "github.pull_request.closed",
                    "merged": True,
                    "resource": "prefect.flow-run.abc",
                },
                "Scheduled",
            ),
            ("dispatch", "Running"),
            ("ok", "Completed"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
