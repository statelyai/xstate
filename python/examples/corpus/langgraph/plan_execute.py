"""Revise a plan after each step.

Run with python -m examples.corpus.langgraph.plan_execute
"""

from xstate import transition as go

from ..case import Case
from ._helpers import _graph, _save

machine = _graph(
    "planner",
    {
        "planner": {"plan": _save("plan", "agent")},
        "agent": {
            "finished": lambda s, enq: go(
                "replan",
                context={"past_steps": [*s.context["past_steps"], s.event["step"]]},
            )
        },
        "replan": {"plan": _save("plan", "agent"), "response": _save("response", "END")},
    },
    past_steps=[],
)

cases = (
    Case(
        "plan-execute",
        "Revise a plan after each step",
        "https://github.com/langchain-ai/langgraph/blob/23961cff61a42b52525f3b20b4094d8d2fba1744/docs/docs/tutorials/plan-and-execute/plan-and-execute.ipynb#L382-L446",
        "The agent appends completed work. The replanner supplies another step or a final response. Events represent planner and agent results.",
        machine,
        [
            ({"type": "plan", "value": ["find", "read"]}, "agent"),
            ({"type": "finished", "step": "find"}, "replan"),
            ({"type": "plan", "value": ["verify"]}, "agent", {"plan": ["verify"]}),
            ({"type": "finished", "step": "verify"}, "replan", {"past_steps": ["find", "verify"]}),
            ({"type": "response", "value": "checked"}, "END", {"response": "checked"}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
