"""WebRTC offer and answer.

Run with python -m examples.corpus.wild.aiortc
"""

from ..case import Case
from ._helpers import flow

machine = flow(
    "stable",
    {
        "stable": {"localOffer": "have-local-offer", "remoteOffer": "have-remote-offer"},
        "have-local-offer": {"remoteAnswer": "stable"},
        "have-remote-offer": {"localAnswer": "stable"},
    },
)

cases = (
    Case(
        "aiortc",
        "WebRTC offer and answer",
        "https://github.com/aiortc/aiortc/blob/e4fe0c627ccbd453886af5172a2220d4c0af7fbd/src/aiortc/rtcpeerconnection.py#L990-L1168",
        "Model signaling after successful description validation. Both local and remote offers can start a negotiation.",
        machine,
        [
            ("localOffer", "have-local-offer"),
            ("remoteAnswer", "stable"),
            ("remoteOffer", "have-remote-offer"),
            ("localAnswer", "stable"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
