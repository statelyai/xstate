"""Wait for a greeter and exchange messages.

Run with python -m examples.corpus.prefect.greeter_mailbox
"""

from xstate import state
from xstate import transition as go

from ..case import Case
from ._helpers import _flow

machine = _flow(
    "launch",
    {
        "launch": state(on={"running": go("prompt")}),
        "prompt": state(
            on={
                "name": lambda s, enq: (
                    go("exit" if s.event["name"] in ("q", "quit") else "await_reply")
                    if s.event["name"]
                    else None
                )
            }
        ),
        "await_reply": state(on={"greeting": go("prompt")}),
        "exit": state(type="final"),
    },
)

cases = (
    Case(
        "greeter-mailbox",
        "Wait for a greeter and exchange messages",
        "https://github.com/PrefectHQ/prefect/blob/d205e38bcb0603b0e3e78f6da060bacfd5d2aace/docs/v3/advanced/interactive.mdx#L699-L758",
        "The sender waits until the greeter runs, then awaits each response. The trace omits deployment, polling and persisted message keys.",
        machine,
        [
            ("running", "prompt"),
            ({"type": "name", "name": ""}, "prompt"),
            ({"type": "name", "name": "Lee"}, "await_reply"),
            ("greeting", "prompt"),
            ({"type": "name", "name": "q"}, "exit"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
