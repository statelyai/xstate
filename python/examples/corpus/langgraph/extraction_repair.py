"""Repair invalid structured output.

Run with python -m examples.corpus.langgraph.extraction_repair
"""

from xstate import transition as go

from ..case import Case
from ._helpers import _graph


def _validate(scope, enq):
    if scope.event["attempt"] > 3:
        return go("END", context={"error": "attempts exhausted"})
    return go("finalizer" if scope.event["valid"] else "fallback")


machine = _graph(
    "count_messages",
    {
        "count_messages": {"counted": "llm"},
        "llm": {"tool_call": "validator", "no_call": "END"},
        "validator": {"validated": _validate},
        "fallback": {"corrected": "validator"},
        "finalizer": {"merged": "END"},
    },
)

cases = (
    Case(
        "extraction-repair",
        "Repair invalid structured output",
        "https://github.com/langchain-ai/langgraph/blob/23961cff61a42b52525f3b20b4094d8d2fba1744/docs/docs/tutorials/extraction/retries.ipynb#L283-L314",
        "A validation error sends the proposed values to a fallback model. The trace supplies attempt numbers. An exhausted budget becomes a terminal error field.",
        machine,
        [
            ("counted", "llm"),
            ("tool_call", "validator"),
            ({"type": "validated", "attempt": 1, "valid": False}, "fallback"),
            ("corrected", "validator"),
            ({"type": "validated", "attempt": 2, "valid": True}, "finalizer"),
            ("merged", "END"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
