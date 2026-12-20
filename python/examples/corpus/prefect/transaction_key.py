"""Skip a committed download.

Run with python -m examples.corpus.prefect.transaction_key
"""

from xstate import state
from xstate import transition as go

from ..case import Case
from ._helpers import _flow

machine = _flow(
    "idle",
    {
        "idle": state(
            on={"run": lambda s, enq: go("skipped" if s.context["committed"] else "download_data")}
        ),
        "download_data": state(on={"downloaded": go("write_data")}),
        "write_data": state(on={"written": go("idle", context={"committed": True})}),
        "skipped": state(type="final"),
    },
    committed=False,
)

cases = (
    Case(
        "transaction-key",
        "Skip a committed download",
        "https://github.com/PrefectHQ/prefect/blob/d205e38bcb0603b0e3e78f6da060bacfd5d2aace/docs/v3/advanced/transactions.mdx#L274-L304",
        "A second run with the same transaction key exits early. A context flag substitutes for the persisted commit record.",
        machine,
        [
            ("run", "download_data"),
            ("downloaded", "write_data"),
            ("written", "idle", {"committed": True}),
            ("run", "skipped"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
