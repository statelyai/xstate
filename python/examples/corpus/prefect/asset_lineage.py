"""Materialize processed data and analytics.

Run with python -m examples.corpus.prefect.asset_lineage
"""

from xstate import state
from xstate import transition as go

from ..case import Case
from ._helpers import _flow

machine = _flow(
    "fetch_raw_data",
    {
        "fetch_raw_data": state(
            on={"raw": lambda s, enq: go("process_data", context={"items": s.event["items"]})}
        ),
        "process_data": state(
            on={
                "process": lambda s, enq: go(
                    "create_analytics",
                    context={"items": [item.upper() for item in s.context["items"]]},
                )
            }
        ),
        "create_analytics": state(
            on={
                "summarize": lambda s, enq: go(
                    "Completed", context={"total_items": len(s.context["items"])}
                )
            }
        ),
        "Completed": state(type="final"),
    },
)

cases = (
    Case(
        "asset-lineage",
        "Materialize processed data and analytics",
        "https://github.com/PrefectHQ/prefect/blob/d205e38bcb0603b0e3e78f6da060bacfd5d2aace/examples/atproto_dashboard_with_prefect_assets.py#L73-L183",
        "The second asset uppercases raw items. The third counts them. Context substitutes for storage and the UI artifact.",
        machine,
        [
            ({"type": "raw", "items": ["red", "blue"]}, "process_data"),
            ("process", "create_analytics", {"items": ["RED", "BLUE"]}),
            ("summarize", "Completed", {"total_items": 2}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
