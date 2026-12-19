"""Pass work between a researcher and a chart generator.

Run with python -m examples.corpus.langgraph.collaboration
"""

from xstate import transition as go

from ..case import Case
from ._helpers import _graph


def _handoff(other):
    def switch(scope, enq):
        message = scope.event["text"]
        return go("END" if "FINAL ANSWER" in message else other, context={"last": message})

    return switch


machine = _graph(
    "researcher",
    {
        "researcher": {"message": _handoff("chart_generator")},
        "chart_generator": {"message": _handoff("researcher")},
    },
)

cases = (
    Case(
        "collaboration",
        "Pass work between a researcher and a chart generator",
        "https://github.com/langchain-ai/langgraph/blob/23961cff61a42b52525f3b20b4094d8d2fba1744/docs/docs/tutorials/multi_agent/multi-agent-collaboration.ipynb#L182-L270",
        "The agents alternate until either response includes the final-answer marker. Context retains the last message.",
        machine,
        [
            ({"type": "message", "text": "table"}, "chart_generator"),
            ({"type": "message", "text": "need units"}, "researcher"),
            ({"type": "message", "text": "seconds"}, "chart_generator"),
            (
                {"type": "message", "text": "FINAL ANSWER: chart"},
                "END",
                {"last": "FINAL ANSWER: chart"},
            ),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
