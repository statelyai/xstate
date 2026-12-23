"""PostgreSQL transaction failure.

Run with python -m examples.corpus.wild.asyncpg
"""

from ..case import Case
from ._helpers import flow

machine = flow(
    "NEW",
    {
        "NEW": {"started": "STARTED", "startFailed": "FAILED"},
        "STARTED": {
            "commit": "COMMITTED",
            "rollback": "ROLLEDBACK",
            "commitFailed": "FAILED",
            "rollbackFailed": "FAILED",
        },
        "COMMITTED": {},
        "ROLLEDBACK": {},
        "FAILED": {},
    },
)

cases = (
    Case(
        "asyncpg",
        "PostgreSQL transaction failure",
        "https://github.com/MagicStack/asyncpg/blob/13b01910da3fe01b8241c31cc86eccb1301a2d39/asyncpg/transaction.py#L137-L211",
        "Use database command results as events. Failed commit enters FAILED instead of a successful terminal state.",
        machine,
        [("started", "STARTED"), ("commitFailed", "FAILED")],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
