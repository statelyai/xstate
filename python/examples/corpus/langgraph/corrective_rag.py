"""Supplement weak documents with a web search.

Run with python -m examples.corpus.langgraph.corrective_rag
"""

from ..case import Case
from ._helpers import _graph

machine = _graph(
    "retrieve",
    {
        "retrieve": {"retrieved": "grade_documents"},
        "grade_documents": {"sufficient": "generate", "search": "transform_query"},
        "transform_query": {"rewritten": "web_search_node"},
        "web_search_node": {"results": "generate"},
        "generate": {"answer": "END"},
    },
)

cases = (
    Case(
        "corrective-rag",
        "Supplement weak documents with a web search",
        "https://github.com/langchain-ai/langgraph/blob/288f4046d72b2af31b1c5a9b3b8f5ce6a97ed0db/examples/rag/langgraph_crag.ipynb#L531-L543",
        "The document grader can request a query transformation. Web results then go directly into generation.",
        machine,
        [
            ("retrieved", "grade_documents"),
            ("search", "transform_query"),
            ("rewritten", "web_search_node"),
            ("results", "generate"),
            ("answer", "END"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
