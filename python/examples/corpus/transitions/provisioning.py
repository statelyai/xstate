"""Recover from failed provisioning.

Run with python -m examples.corpus.transitions.provisioning
"""

from xstate import Machine, state, transition

from ..case import Case


def provision():
    boot: dict = {"ready": transition("os_ready"), "boot": transition("booting")}
    checks: dict = {"run_checks": transition("testing"), "provision": transition("provisioning")}
    return Machine(
        {
            "initial": "new",
            "on": {"fail": transition(".failed")},
            "states": {
                "new": state(on={"approve": transition("approved")}),
                "approved": state(
                    on={"add_to_iv": transition("in_iv"), "finish": transition("finished")}
                ),
                "in_iv": state(
                    on={"create": transition("initializing"), "init": transition("initializing")}
                ),
                "initializing": state(on=boot),
                "booting": state(on=boot),
                "os_ready": state(on=checks),
                "provisioning": state(on={"provisioning_done": transition("os_ready")}),
                "testing": state(on={"approve": transition("approved")}),
                "failed": state(
                    tags=["error", "urgent"],
                    on={
                        **checks,
                        "add_to_iv": transition("in_iv"),
                        "create": transition("initializing"),
                    },
                ),
                "finished": {},
            },
        }
    )


machine = provision()

cases = (
    Case(
        "provisioning",
        "Recover from failed provisioning",
        "https://github.com/pytransitions/transitions/blob/bd42b38f3627e6bca7274fb4d9af2e105f75da7c/examples/Playground.ipynb#L185-L223",
        "Use the notebook's constant successful approval check. Omit graph rendering, unreachable states and external callbacks.",
        machine,
        [
            ("approve", "approved"),
            ("add_to_iv", "in_iv"),
            ("init", "initializing"),
            ("boot", "booting"),
            ("ready", "os_ready"),
            ("provision", "provisioning"),
            ("fail", "failed"),
            ("provision", "provisioning"),
            ("provisioning_done", "os_ready"),
            ("run_checks", "testing"),
            ("approve", "approved"),
            ("finish", "finished"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
