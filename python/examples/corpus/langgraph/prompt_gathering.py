"""Generate a prompt after gathering requirements.

Run with python -m examples.corpus.langgraph.prompt_gathering
"""

from ..case import Case
from ._helpers import _graph

machine = _graph(
    "info",
    {
        "info": {"human": "info", "assistant": "END", "tool_call": "add_tool_message"},
        "add_tool_message": {"ack": "prompt"},
        "prompt": {"generated": "END"},
    },
)

cases = (
    Case(
        "prompt-gathering",
        "Generate a prompt after gathering requirements",
        "https://github.com/langchain-ai/langgraph/blob/23961cff61a42b52525f3b20b4094d8d2fba1744/docs/docs/tutorials/chatbots/information-gather-prompting.ipynb#L232-L291",
        "The last message determines whether to gather more information, stop, or add a tool response and generate the prompt.",
        machine,
        [
            ("human", "info"),
            ("tool_call", "add_tool_message"),
            ("ack", "prompt"),
            ("generated", "END"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
