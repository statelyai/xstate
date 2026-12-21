"""Stop the garage motor at each sensor.

Run with python -m examples.corpus.automat.garage
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "closed",
        "states": {
            "closed": state(on={"pushButton": transition("opening", context={"motor": "up"})}),
            "opening": state(on={"openSensor": transition("opened", context={"motor": "stop"})}),
            "opened": state(on={"pushButton": transition("closing", context={"motor": "down"})}),
            "closing": state(on={"closeSensor": transition("closed", context={"motor": "stop"})}),
        },
    }
)

cases = (
    Case(
        "garage",
        "Stop the garage motor at each sensor",
        "https://github.com/glyph/automat/blob/dfcb74cad3622113fb6a89d75ce823ecf5ecbd88/docs/examples/garage_door.py#L67-L95",
        "Record motor commands. A sensor event stops each direction of travel.",
        machine,
        [
            ("pushButton", "opening", {"motor": "up"}),
            ("openSensor", "opened", {"motor": "stop"}),
            ("pushButton", "closing", {"motor": "down"}),
            ("closeSensor", "closed", {"motor": "stop"}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
