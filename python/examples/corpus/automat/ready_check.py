"""Wait for all brewing supplies.

Run with python -m examples.corpus.automat.ready_check
"""

from xstate import Machine, state, transition

from ..case import Case


def supply(scope, enq):
    loaded = scope.context["loaded"] + [scope.event["type"]]
    if set(loaded) == {"put_in_beans", "put_in_water", "put_in_carafe"}:
        enq.raise_event("_ready")
    return transition(context={"loaded": loaded})


machine = Machine(
    {
        "initial": "not_ready",
        "context": {"loaded": []},
        "states": {
            "not_ready": state(
                on={
                    "put_in_beans": supply,
                    "put_in_water": supply,
                    "put_in_carafe": supply,
                    "_ready": transition("ready"),
                }
            ),
            "ready": state(on={"brew_button": transition("brewing", context={"light": True})}),
            "brewing": state(
                on={"wait_a_while": transition("not_ready", context={"light": False, "loaded": []})}
            ),
        },
    }
)

cases = (
    Case(
        "ready-check",
        "Wait for all brewing supplies",
        "https://github.com/glyph/automat/blob/dfcb74cad3622113fb6a89d75ce823ecf5ecbd88/docs/examples/coffee_expanded.py#L117-L174",
        "Model supply presence and brew light. The trace uses one empty carafe and one brewing cycle.",
        machine,
        [
            ("put_in_beans", "not_ready"),
            ("put_in_water", "not_ready"),
            ("put_in_carafe", "ready"),
            ("brew_button", "brewing", {"light": True}),
            ("wait_a_while", "not_ready", {"light": False}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
