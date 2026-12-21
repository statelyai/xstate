"""Update the browser scratchpad after a tool call.

Run with python -m examples.corpus.langgraph.web_voyager
"""

from xstate import transition as go

from ..case import Case
from ._helpers import _graph, _save

_BROWSER_TOOLS = ("Click", "Type", "Scroll", "Wait", "GoBack", "Google")

machine = _graph(
    "agent",
    {
        "agent": {
            **{name: name for name in _BROWSER_TOOLS},
            "retry": "agent",
            "ANSWER": "END",
        },
        **{
            name: {"observation": _save("observation", "update_scratchpad")}
            for name in _BROWSER_TOOLS
        },
        "update_scratchpad": {
            "update": lambda s, enq: go(
                "agent",
                context={"scratchpad": [*s.context["scratchpad"], s.context["observation"]]},
            )
        },
    },
    scratchpad=[],
)

cases = (
    Case(
        "web-voyager",
        "Update the browser scratchpad after a tool call",
        "https://github.com/langchain-ai/langgraph/blob/23961cff61a42b52525f3b20b4094d8d2fba1744/docs/docs/tutorials/web-navigation/web_voyager.ipynb#L660-L698",
        "A retry returns to the agent without a tool. Each successful action contributes an observation to the scratchpad. No browser runs.",
        machine,
        [
            ("retry", "agent"),
            ("Scroll", "Scroll"),
            ({"type": "observation", "value": "footer"}, "update_scratchpad"),
            ("update", "agent", {"scratchpad": ["footer"]}),
            ("ANSWER", "END"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
