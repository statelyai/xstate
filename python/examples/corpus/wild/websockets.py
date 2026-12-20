"""WebSocket shutdown after EOF.

Run with python -m examples.corpus.wild.websockets
"""

from xstate import transition

from ..case import Case
from ._helpers import flow

machine = flow(
    "OPEN",
    {
        "OPEN": {
            "receiveClose": transition("CLOSING", context={"echo": True}),
            "eof": "CLOSED",
        },
        "CLOSING": {"eof": "CLOSED"},
        "CLOSED": {},
    },
)

cases = (
    Case(
        "websockets",
        "WebSocket shutdown after EOF",
        "https://github.com/python-websockets/websockets/blob/52b100c233e58fd063a744d3eb0ad642ed2c10cc/src/websockets/protocol.py#L640-L731",
        "Track a peer close frame, the local reply and eventual EOF. Frame parsing and transport shutdown are omitted.",
        machine,
        [("receiveClose", "CLOSING", {"echo": True}), ("eof", "CLOSED")],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
