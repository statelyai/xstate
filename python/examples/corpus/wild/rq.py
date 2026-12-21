"""Redis Queue deferred retry.

Run with python -m examples.corpus.wild.rq
"""

from ..case import Case
from ._helpers import flow

machine = flow(
    "queued",
    {
        "queued": {"prepare_for_execution": "started"},
        "started": {"success": "finished", "retryLater": "scheduled"},
        "scheduled": {"enqueue": "queued"},
        "finished": {},
    },
)

cases = (
    Case(
        "rq",
        "Redis Queue deferred retry",
        "https://github.com/rq/rq/blob/b157f6d24f1126406f5d04e69e08650a9bfbc80c/rq/job.py#L1511-L1758",
        "Drive the worker and retry scheduler explicitly. Omit Redis transactions, cleanup and callbacks.",
        machine,
        [
            ("prepare_for_execution", "started"),
            ("retryLater", "scheduled"),
            ("enqueue", "queued"),
            ("prepare_for_execution", "started"),
            ("success", "finished"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
