"""Revise a draft with tool evidence.

Run with python -m examples.corpus.langgraph.reflexion
"""

from ..case import Case
from ._helpers import _graph, _message

machine = _graph(
    "draft",
    {
        "draft": {"written": _message("execute_tools")},
        "execute_tools": {"result": _message("revise")},
        "revise": {"revision": _message("execute_tools", limit=5)},
    },
    messages=0,
)

cases = (
    Case(
        "reflexion",
        "Revise a draft with tool evidence",
        "https://github.com/langchain-ai/langgraph/blob/23961cff61a42b52525f3b20b4094d8d2fba1744/docs/docs/tutorials/reflexion/reflexion.ipynb#L424-L459",
        "The revision step counts trailing tool and AI messages. This trace assumes one message per node and no interleaved user messages.",
        machine,
        [
            ("written", "execute_tools"),
            ("result", "revise"),
            ("revision", "execute_tools"),
            ("result", "revise"),
            ("revision", "execute_tools", {"messages": 5}),
            ("result", "revise"),
            ("revision", "END", {"messages": 7}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
