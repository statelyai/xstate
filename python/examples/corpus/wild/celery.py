"""Celery out-of-order task events.

Run with python -m examples.corpus.wild.celery
"""

from ..case import Case
from ._helpers import flow

machine = flow(
    "PENDING",
    {
        "PENDING": {"received": "RECEIVED"},
        "RECEIVED": {"started": "STARTED"},
        "STARTED": {"received": "STARTED", "retried": "RETRY", "succeeded": "SUCCESS"},
        "RETRY": {"received": "RECEIVED"},
        "SUCCESS": {"started": "SUCCESS"},
    },
)

cases = (
    Case(
        "celery",
        "Celery out-of-order task events",
        "https://github.com/celery/celery/blob/72e1579830b3a475ae17a9109dab4a6fbb095adb/celery/events/state.py#L268-L339",
        "Project the task event precedence rule. Late receipt preserves STARTED, while RETRY allows another receipt. Metadata merges are omitted.",
        machine,
        [
            ("received", "RECEIVED"),
            ("started", "STARTED"),
            ("received", "STARTED"),
            ("retried", "RETRY"),
            ("received", "RECEIVED"),
            ("started", "STARTED"),
            ("succeeded", "SUCCESS"),
            ("started", "SUCCESS"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
