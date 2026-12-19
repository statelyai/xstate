"""Twisted reconnect and restart.

Run with python -m examples.corpus.wild.twisted
"""

from ..case import Case
from ._helpers import flow

machine = flow(
    "Init",
    {
        "Init": {"start": "Connecting", "stop": "Stopped"},
        "Connecting": {"_connectionMade": "Connected", "_connectionFailed": "Waiting"},
        "Connected": {"_clientDisconnected": "Waiting", "stop": "Disconnecting"},
        "Waiting": {"_reconnect": "Connecting", "stop": "Stopped"},
        "Disconnecting": {"start": "Restarting", "_clientDisconnected": "Stopped"},
        "Restarting": {"_clientDisconnected": "Connecting"},
        "Stopped": {"start": "Connecting"},
    },
)

cases = (
    Case(
        "twisted",
        "Twisted reconnect and restart",
        "https://github.com/twisted/twisted/blob/2fb7adb98a4bd2f704964eb76dacb284f3bf3c3c/src/twisted/application/_client_service.py#L323-L416",
        "The Automat client service can receive start during shutdown. Drive reconnection and disconnection callbacks explicitly.",
        machine,
        [
            ("start", "Connecting"),
            ("_connectionFailed", "Waiting"),
            ("_reconnect", "Connecting"),
            ("_connectionMade", "Connected"),
            ("stop", "Disconnecting"),
            ("start", "Restarting"),
            ("_clientDisconnected", "Connecting"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
