"""Adapt reasoning modules to a task.

Run with python -m examples.corpus.langgraph.self_discover
"""

from ..case import Case
from ._helpers import _graph, _save

machine = _graph(
    "select",
    {
        "select": {"selected": _save("selected_modules", "adapt")},
        "adapt": {"adapted": _save("adapted_modules", "structure")},
        "structure": {"structured": _save("reasoning_structure", "reason")},
        "reason": {"solved": _save("answer", "END")},
    },
)

cases = (
    Case(
        "self-discover",
        "Adapt reasoning modules to a task",
        "https://github.com/langchain-ai/langgraph/blob/23961cff61a42b52525f3b20b4094d8d2fba1744/docs/docs/tutorials/self-discover/self-discover.ipynb#L181-L221",
        "Four ordered transformations populate distinct state fields. Events supply short stand-ins for model outputs.",
        machine,
        [
            ({"type": "selected", "value": "count"}, "adapt"),
            ({"type": "adapted", "value": "count pairs"}, "structure"),
            ({"type": "structured", "value": "group by two"}, "reason"),
            (
                {"type": "solved", "value": "four"},
                "END",
                {"answer": "four", "selected_modules": "count"},
            ),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
