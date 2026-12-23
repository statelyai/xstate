"""HTTPX raw response consumption.

Run with python -m examples.corpus.wild.httpx
"""

from xstate import transition

from ..case import Case
from ._helpers import flow

machine = flow(
    "unread",
    {
        "unread": {"iter_raw": "consuming", "close": "closed"},
        "consuming": {
            "iter_raw": transition(context={"error": "StreamConsumed"}),
            "chunk": "consuming",
            "exhausted": "consumed",
        },
        "consumed": {"iter_raw": transition(context={"error": "StreamConsumed"})},
        "closed": {"iter_raw": transition(context={"error": "StreamClosed"})},
    },
)

cases = (
    Case(
        "httpx",
        "HTTPX raw response consumption",
        "https://github.com/encode/httpx/blob/e347fb5e93b91f7cf63a575f595f33db8d90fe20/httpx/_models.py#L928-L973",
        "Represent the consumed and closed flags as phases. A repeated iteration records the stream error in context.",
        machine,
        [
            ("iter_raw", "consuming"),
            ("iter_raw", "consuming", {"error": "StreamConsumed"}),
            ("chunk", "consuming"),
            ("exhausted", "consumed"),
            ("iter_raw", "consumed", {"error": "StreamConsumed"}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
