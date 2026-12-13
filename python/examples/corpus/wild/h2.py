"""HTTP/2 endpoint role.

Run with python -m examples.corpus.wild.h2
"""

from ..case import Case
from ._helpers import flow

machine = flow(
    "IDLE",
    {
        "IDLE": {
            "SEND_SETTINGS": "IDLE",
            "SEND_HEADERS": "CLIENT_OPEN",
            "RECV_HEADERS": "SERVER_OPEN",
        },
        "CLIENT_OPEN": {"RECV_HEADERS": "CLIENT_OPEN", "RECV_GOAWAY": "CLOSED"},
        "SERVER_OPEN": {"SEND_HEADERS": "SERVER_OPEN", "SEND_GOAWAY": "CLOSED"},
        "CLOSED": {},
    },
)

cases = (
    Case(
        "h2",
        "HTTP/2 endpoint role",
        "https://github.com/python-hyper/h2/blob/a837277995ed2a1b0f58ae52114762509a29cac8/src/h2/connection.py#L131-L248",
        "SETTINGS leaves the role undecided. The direction of the first HEADERS selects it. Only the illustrated frame subset is modeled.",
        machine,
        [
            ("SEND_SETTINGS", "IDLE"),
            ("SEND_HEADERS", "CLIENT_OPEN"),
            ("RECV_HEADERS", "CLIENT_OPEN"),
            ("RECV_GOAWAY", "CLOSED"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
