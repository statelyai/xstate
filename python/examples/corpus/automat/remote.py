"""Ignore a second remote while opening.

Run with python -m examples.corpus.automat.remote
"""

from xstate import Machine, state, transition

from ..case import Case


def remember_remote(scope, enq):
    return transition(context={"remote": scope.event["remoteID"]})


machine = Machine(
    {
        "initial": "closed",
        "states": {
            "closed": state(on={"pushButton": transition("opening")}),
            "opening": state(entry=remember_remote, on={"openSensor": transition("opened")}),
            "opened": state(on={"pushButton": transition("closing", context={"beep": True})}),
            "closing": state(entry=remember_remote, on={"closeSensor": transition("closed")}),
        },
    }
)

cases = (
    Case(
        "remote",
        "Ignore a second remote while opening",
        "https://github.com/glyph/automat/blob/dfcb74cad3622113fb6a89d75ce823ecf5ecbd88/docs/examples/garage_door_security.py#L75-L122",
        "Track the accepted remote ID. The unsupported press is unhandled in Python XState, while Automat raises NoTransition.",
        machine,
        [
            ({"type": "pushButton", "remoteID": "alice"}, "opening"),
            ({"type": "pushButton", "remoteID": "bob"}, "opening", {"remote": "alice"}),
            ("openSensor", "opened"),
            (
                {"type": "pushButton", "remoteID": "carol"},
                "closing",
                {"remote": "carol", "beep": True},
            ),
            ("closeSensor", "closed"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
