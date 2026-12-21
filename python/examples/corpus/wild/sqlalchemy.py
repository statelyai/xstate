"""SQLAlchemy session transaction.

Run with python -m examples.corpus.wild.sqlalchemy
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "ACTIVE",
        "states": {
            "ACTIVE": state(
                on={"prepare": transition("PREPARED"), "rollback": transition("DEACTIVE")}
            ),
            "PREPARED": state(
                on={"commit": transition("COMMITTED"), "rollback": transition("DEACTIVE")}
            ),
            "COMMITTED": state(always=transition("CLOSED", context={"outcome": "committed"})),
            "DEACTIVE": state(always=transition("CLOSED", context={"outcome": "rolled back"})),
            "CLOSED": state(type="final"),
        },
    }
)

cases = (
    Case(
        "sqlalchemy",
        "SQLAlchemy session transaction",
        "https://github.com/sqlalchemy/sqlalchemy/blob/c3c8a1f40d787ae9e693de7130454f491589daf9/lib/sqlalchemy/orm/session.py#L1398-L1524",
        "Trace the internal phases of an outer transaction. Commit and rollback record their outcome before automatic close.",
        machine,
        [("prepare", "PREPARED"), ("commit", "CLOSED", {"outcome": "committed"})],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
