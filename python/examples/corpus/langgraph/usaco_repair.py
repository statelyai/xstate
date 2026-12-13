"""Reuse retrieved examples after a failed solution.

Run with python -m examples.corpus.langgraph.usaco_repair
"""

from ..case import Case
from ._helpers import _graph

machine = _graph(
    "draft",
    {
        "draft": {"drafted": "retrieve"},
        "retrieve": {"examples": "solve"},
        "solve": {"solution": "evaluate"},
        "evaluate": {"success": "END", "failure": "solve"},
    },
)

cases = (
    Case(
        "usaco-repair",
        "Reuse retrieved examples after a failed solution",
        "https://github.com/langchain-ai/langgraph/blob/23961cff61a42b52525f3b20b4094d8d2fba1744/docs/docs/tutorials/usaco/usaco.ipynb#L1037-L1053",
        "The solver revises an unsuccessful program without repeating drafting or retrieval. Evaluation events stand in for the test runner.",
        machine,
        [
            ("drafted", "retrieve"),
            ("examples", "solve"),
            ("solution", "evaluate"),
            ("failure", "solve"),
            ("solution", "evaluate"),
            ("success", "END"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
