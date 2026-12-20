"""ICE candidate pair retry.

Run with python -m examples.corpus.wild.aioice
"""

from ..case import Case
from ._helpers import flow

machine = flow(
    "FROZEN",
    {
        "FROZEN": {"trigger": "WAITING"},
        "WAITING": {"check": "IN_PROGRESS"},
        "IN_PROGRESS": {"failure": "FAILED", "success": "SUCCEEDED"},
        "FAILED": {"trigger": "WAITING"},
        "SUCCEEDED": {},
    },
)

cases = (
    Case(
        "aioice",
        "ICE candidate pair retry",
        "https://github.com/aiortc/aioice/blob/72fb5d4383e1b991383ff8e89c76f220e17d298c/src/aioice/ice.py#L1016-L1151",
        "A triggered check puts a failed candidate back on the waiting list. Treat completed connectivity checks as input events.",
        machine,
        [
            ("trigger", "WAITING"),
            ("check", "IN_PROGRESS"),
            ("failure", "FAILED"),
            ("trigger", "WAITING"),
            ("check", "IN_PROGRESS"),
            ("success", "SUCCEEDED"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
