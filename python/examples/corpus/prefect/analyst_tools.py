"""Inspect the dataset before analysis.

Run with python -m examples.corpus.prefect.analyst_tools
"""

from xstate import state
from xstate import transition as go

from ..case import Case
from ._helpers import _flow

machine = _flow(
    "create_sample_dataset",
    {
        "create_sample_dataset": state(on={"ready": go("get_column_info")}),
        "get_column_info": state(on={"schema": go("analyze")}),
        "analyze": state(
            on={
                "stats": go("calculate_statistics"),
                "outliers": go("detect_anomalies"),
                "report": go("Completed"),
            }
        ),
        "calculate_statistics": state(on={"result": go("analyze")}),
        "detect_anomalies": state(on={"result": go("analyze")}),
        "Completed": state(type="final"),
    },
)

cases = (
    Case(
        "analyst-tools",
        "Inspect the dataset before analysis",
        "https://github.com/PrefectHQ/prefect/blob/d205e38bcb0603b0e3e78f6da060bacfd5d2aace/examples/ai_data_analyst_with_pydantic_ai.py#L172-L267",
        "The agent prompt asks for column information first. This model enforces that order and replays tool choices without a model, dataframe, or retry timers.",
        machine,
        [
            ("ready", "get_column_info"),
            ("schema", "analyze"),
            ("stats", "calculate_statistics"),
            ("result", "analyze"),
            ("outliers", "detect_anomalies"),
            ("result", "analyze"),
            ("report", "Completed"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
