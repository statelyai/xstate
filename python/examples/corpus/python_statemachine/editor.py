"""Restore the editor mode.

Run with python -m examples.corpus.python_statemachine.editor
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "editor",
        "states": {
            "editor": state(
                initial="source",
                states={
                    "source": state(on={"toggle": transition("visual")}),
                    "visual": state(on={"toggle": transition("source")}),
                    "h": state(type="history", target="source"),
                },
                on={"open_settings": transition("settings")},
            ),
            "settings": state(on={"back": transition("editor.h")}),
        },
    }
)

cases = (
    Case(
        "editor",
        "Restore the editor mode",
        "https://github.com/fgmacedo/python-statemachine/blob/ec5d8173f740b37941818df13727db9d64ef498d/README.md#L226-L244",
        "Leaving settings targets a shallow history node. A first visit defaults to source mode.",
        machine,
        [
            ("toggle", {"editor": "visual"}),
            ("open_settings", "settings"),
            ("back", {"editor": "visual"}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
