"""Stop code generation after three attempts.

Run with python -m examples.corpus.langgraph.code_check
"""

from xstate import transition as go

from ..case import Case
from ._helpers import _graph


def _check_code(scope, enq):
    attempt = scope.context["iterations"] + 1
    passed = scope.event["passed"]
    return go(
        "END" if passed or attempt == 3 else "generate",
        context={"iterations": attempt, "passed": passed},
    )


machine = _graph(
    "generate",
    {"generate": {"generated": "check_code"}, "check_code": {"check": _check_code}},
    iterations=0,
)

cases = (
    Case(
        "code-check",
        "Stop code generation after three attempts",
        "https://github.com/langchain-ai/langgraph/blob/23961cff61a42b52525f3b20b4094d8d2fba1744/docs/docs/tutorials/code_assistant/langgraph_code_assistant.ipynb#L398-L592",
        "The tutorial disables reflection by default. Each check reports success or failure without running generated code. The third failure ends the loop.",
        machine,
        [
            ("generated", "check_code"),
            ({"type": "check", "passed": False}, "generate", {"iterations": 1}),
            ("generated", "check_code"),
            ({"type": "check", "passed": False}, "generate", {"iterations": 2}),
            ("generated", "check_code"),
            ({"type": "check", "passed": False}, "END", {"iterations": 3, "passed": False}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
