"""Route a question and grade generated answers.

Run with python -m examples.corpus.langgraph.adaptive_rag
"""

from ..case import Case
from ._helpers import _graph

machine = _graph(
    "route_question",
    {
        "route_question": {"web_search": "web_search", "vectorstore": "retrieve"},
        "web_search": {"results": "generate"},
        "retrieve": {"results": "grade_documents"},
        "grade_documents": {"relevant": "generate", "empty": "transform_query"},
        "transform_query": {"rewritten": "retrieve"},
        "generate": {
            "not supported": "generate",
            "not useful": "transform_query",
            "useful": "END",
        },
    },
)

cases = (
    Case(
        "adaptive-rag",
        "Route a question and grade generated answers",
        "https://github.com/langchain-ai/langgraph/blob/288f4046d72b2af31b1c5a9b3b8f5ce6a97ed0db/examples/rag/langgraph_adaptive_rag.ipynb#L746-L781",
        "A routing decision starts with search or retrieval. Unsupported answers retry generation. Unhelpful answers send the question through rewriting and retrieval.",
        machine,
        [
            ("web_search", "web_search"),
            ("results", "generate"),
            ("not supported", "generate"),
            ("not useful", "transform_query"),
            ("rewritten", "retrieve"),
            ("results", "grade_documents"),
            ("relevant", "generate"),
            ("useful", "END"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
