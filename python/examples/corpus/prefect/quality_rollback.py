"""Compensate a failed file quality check.

Run with python -m examples.corpus.prefect.quality_rollback
"""

from xstate import state
from xstate import transition as go

from ..case import Case
from ._helpers import _flow

machine = _flow(
    "write_file",
    {
        "write_file": state(on={"written": go("quality_test", context={"exists": True})}),
        "quality_test": state(
            on={"checked": lambda s, enq: go("del_file" if s.event["lines"] < 2 else "Committed")}
        ),
        "del_file": state(on={"removed": go("RolledBack", context={"exists": False})}),
        "Committed": state(type="final"),
        "RolledBack": state(type="final"),
    },
)

cases = (
    Case(
        "quality-rollback",
        "Compensate a failed file quality check",
        "https://github.com/PrefectHQ/prefect/blob/d205e38bcb0603b0e3e78f6da060bacfd5d2aace/docs/v3/advanced/transactions.mdx#L42-L78",
        "A file with fewer than two lines fails validation. The rollback hook removes the staged file. The model tracks file existence in memory.",
        machine,
        [
            ("written", "quality_test", {"exists": True}),
            ({"type": "checked", "lines": 1}, "del_file"),
            ("removed", "RolledBack", {"exists": False}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
