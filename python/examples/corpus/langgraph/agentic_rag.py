"""Let an agent decide whether to retrieve.

Run with python -m examples.corpus.langgraph.agentic_rag
"""

from ..case import Case
from ._helpers import _graph

machine = _graph(
    "agent",
    {
        "agent": {"tools": "retrieve", "direct": "END"},
        "retrieve": {"relevant": "generate", "irrelevant": "rewrite"},
        "rewrite": {"rewritten": "agent"},
        "generate": {"answer": "END"},
    },
)

cases = (
    Case(
        "agentic-rag",
        "Let an agent decide whether to retrieve",
        "https://github.com/langchain-ai/langgraph/blob/288f4046d72b2af31b1c5a9b3b8f5ce6a97ed0db/examples/rag/langgraph_agentic_rag.ipynb#L417-L444",
        "The agent can respond directly or request documents. A poor match sends a rewritten question to the agent for another decision.",
        machine,
        [
            ("tools", "retrieve"),
            ("irrelevant", "rewrite"),
            ("rewritten", "agent"),
            ("tools", "retrieve"),
            ("relevant", "generate"),
            ("answer", "END"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
