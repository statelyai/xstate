"""Alternate generation with critique.

Run with python -m examples.corpus.langgraph.reflection
"""

from ..case import Case
from ._helpers import _graph, _message

machine = _graph(
    "generate",
    {
        "generate": {"draft": _message("reflect", limit=6)},
        "reflect": {"critique": _message("generate")},
    },
    messages=1,
)

cases = (
    Case(
        "reflection",
        "Alternate generation with critique",
        "https://github.com/langchain-ai/langgraph/blob/23961cff61a42b52525f3b20b4094d8d2fba1744/docs/docs/tutorials/reflection/reflection.ipynb#L348-L365",
        "Each generation and critique contributes a message. The generator checks the length after writing its answer. The trace starts with one user message.",
        machine,
        [
            ("draft", "reflect"),
            ("critique", "generate"),
            ("draft", "reflect"),
            ("critique", "generate"),
            ("draft", "reflect", {"messages": 6}),
            ("critique", "generate"),
            ("draft", "END", {"messages": 8}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
