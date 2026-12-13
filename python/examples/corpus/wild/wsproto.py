"""wsproto close handshake.

Run with python -m examples.corpus.wild.wsproto
"""

from ..case import Case
from ._helpers import flow

machine = flow(
    "OPEN",
    {
        "OPEN": {"sendClose": "LOCAL_CLOSING", "receiveClose": "REMOTE_CLOSING"},
        "LOCAL_CLOSING": {"receiveClose": "CLOSED"},
        "REMOTE_CLOSING": {"sendClose": "CLOSED"},
        "CLOSED": {},
    },
)

cases = (
    Case(
        "wsproto",
        "wsproto close handshake",
        "https://github.com/python-hyper/wsproto/blob/5e0685d0740ec30716897442f336de1118f5f40a/src/wsproto/connection.py#L92-L192",
        "Either peer can initiate closure. Distinguish sending a reply from initiating the handshake.",
        machine,
        [("receiveClose", "REMOTE_CLOSING"), ("sendClose", "CLOSED")],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
