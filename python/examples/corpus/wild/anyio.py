"""AnyIO drain after last sender closes.

Run with python -m examples.corpus.wild.anyio
"""

from xstate import transition

from ..case import Case
from ._helpers import flow

machine = flow(
    "buffered",
    {
        "buffered": {"closeSender": "draining"},
        "draining": {"receive": transition("empty", context={"received": "last"})},
        "empty": {"receive": transition("ended", context={"error": "EndOfStream"})},
        "ended": {},
    },
)

cases = (
    Case(
        "anyio",
        "AnyIO drain after last sender closes",
        "https://github.com/agronholm/anyio/blob/ab0a88f80c7cb4c0e55b7c30ecb8f998b16f3f75/src/anyio/streams/memory.py#L92-L114",
        "Start with one buffered item. A receiver can retrieve it after the send side closes. The next receive sees EndOfStream.",
        machine,
        [
            ("closeSender", "draining"),
            ("receive", "empty", {"received": "last"}),
            ("receive", "ended", {"error": "EndOfStream"}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
