"""h11 streaming request.

Run with python -m examples.corpus.wild.h11
"""

from ..case import Case
from ._helpers import flow

machine = flow(
    "IDLE",
    {
        "IDLE": {"Request": "SEND_BODY", "ConnectionClosed": "CLOSED"},
        "SEND_BODY": {"Data": "SEND_BODY", "EndOfMessage": "DONE"},
        "DONE": {"ConnectionClosed": "CLOSED"},
        "CLOSED": {"ConnectionClosed": "CLOSED"},
    },
)

cases = (
    Case(
        "h11",
        "h11 streaming request",
        "https://github.com/python-hyper/h11/blob/62c5068c971579d61fa1b55373390e12f25fd856/h11/_state.py#L196-L204",
        "Follow an HTTP/1 request with keep-alive enabled through explicit close. Omit upgrades and connection reuse.",
        machine,
        [
            ("Request", "SEND_BODY"),
            ("Data", "SEND_BODY"),
            ("Data", "SEND_BODY"),
            ("EndOfMessage", "DONE"),
            ("ConnectionClosed", "CLOSED"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
