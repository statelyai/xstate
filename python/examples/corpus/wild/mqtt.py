"""Paho asynchronous connect.

Run with python -m examples.corpus.wild.mqtt
"""

from ..case import Case
from ._helpers import flow

machine = flow(
    "NEW",
    {
        "NEW": {"connect_async": "CONNECT_ASYNC"},
        "CONNECT_ASYNC": {"reconnect": "CONNECTING"},
        "CONNECTING": {"socketFailure": "CONNECTION_LOST"},
        "CONNECTION_LOST": {"reconnect": "CONNECTING"},
    },
)

cases = (
    Case(
        "mqtt",
        "Paho asynchronous connect",
        "https://github.com/eclipse-paho/paho.mqtt.python/blob/e3eab734a576e68c224f71b06e96368b17c205ff/src/paho/mqtt/client.py#L1509-L1684",
        "Follow an asynchronous connection attempt through a socket failure. State names omit the MQTT_CS prefix.",
        machine,
        [
            ("connect_async", "CONNECT_ASYNC"),
            ("reconnect", "CONNECTING"),
            ("socketFailure", "CONNECTION_LOST"),
            ("reconnect", "CONNECTING"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
