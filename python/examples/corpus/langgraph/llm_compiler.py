"""Replan when the joiner requests more work.

Run with python -m examples.corpus.langgraph.llm_compiler
"""

from ..case import Case
from ._helpers import _graph

machine = _graph(
    "plan_and_schedule",
    {
        "plan_and_schedule": {"batch.finished": "join"},
        "join": {"ai": "END", "replan": "plan_and_schedule"},
    },
)

cases = (
    Case(
        "llm-compiler",
        "Replan when the joiner requests more work",
        "https://github.com/langchain-ai/langgraph/blob/23961cff61a42b52525f3b20b4094d8d2fba1744/docs/docs/tutorials/llm-compiler/LLMCompiler.ipynb#L1154-L1174",
        "A joiner returns a final AI message or a request to plan again. Each scheduled batch appears as one event.",
        machine,
        [
            ("batch.finished", "join"),
            ("replan", "plan_and_schedule"),
            ("batch.finished", "join"),
            ("ai", "END"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
