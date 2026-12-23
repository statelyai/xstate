"""End a simulated conversation.

Run with python -m examples.corpus.langgraph.simulated_customer
"""

from xstate import transition as go

from ..case import Case
from ._helpers import _graph, _message


def _chat(scope, enq):
    messages = scope.context["messages"] + 1
    return go(
        "END" if messages > 6 or scope.event["text"] == "FINISHED" else "chat_bot",
        context={"messages": messages},
    )


machine = _graph(
    "chat_bot",
    {"chat_bot": {"reply": _message("user")}, "user": {"message": _chat}},
    messages=0,
)

cases = (
    Case(
        "simulated-customer",
        "End a simulated conversation",
        "https://github.com/langchain-ai/langgraph/blob/23961cff61a42b52525f3b20b4094d8d2fba1744/docs/docs/tutorials/chatbot-simulation-evaluation/agent-simulation-evaluation.ipynb#L312-L366",
        "A simulated user can finish the exchange explicitly. Otherwise the conversation stops after more than six messages.",
        machine,
        [
            ("reply", "user"),
            ({"type": "message", "text": "clarify"}, "chat_bot"),
            ("reply", "user"),
            ({"type": "message", "text": "FINISHED"}, "END", {"messages": 4}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
