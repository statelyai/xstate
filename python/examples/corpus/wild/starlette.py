"""Starlette ASGI denial response.

Run with python -m examples.corpus.wild.starlette
"""

from xstate import transition

from ..case import Case
from ._helpers import flow

machine = flow(
    "CONNECTING",
    {
        "CONNECTING": {
            "websocket.accept": "CONNECTED",
            "websocket.close": "DISCONNECTED",
            "websocket.http.response.start": "RESPONSE",
        },
        "CONNECTED": {"websocket.send": "CONNECTED", "websocket.close": "DISCONNECTED"},
        "RESPONSE": {
            "websocket.http.response.body": lambda s, enq: transition(
                "RESPONSE" if s.event.get("more_body", False) else "DISCONNECTED"
            )
        },
        "DISCONNECTED": {},
    },
)

cases = (
    Case(
        "starlette",
        "Starlette ASGI denial response",
        "https://github.com/Kludex/starlette/blob/3b1f01ec1e1900837158b08651377a41d25e9817/starlette/websockets.py#L68-L102",
        "Model the application side only. A streaming HTTP denial stays in RESPONSE until the last body chunk.",
        machine,
        [
            ("websocket.http.response.start", "RESPONSE"),
            ({"type": "websocket.http.response.body", "more_body": True}, "RESPONSE"),
            ("websocket.http.response.body", "DISCONNECTED"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
