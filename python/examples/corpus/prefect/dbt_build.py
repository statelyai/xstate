"""Order dbt commands.

Run with python -m examples.corpus.prefect.dbt_build
"""

from xstate import state
from xstate import transition as go

from ..case import Case
from ._helpers import _flow

machine = _flow(
    "build_dbt_project",
    {
        "build_dbt_project": state(on={"ready": go("create_dbt_profiles")}),
        "create_dbt_profiles": state(on={"profiles": go("deps")}),
        "deps": state(on={"installed": go("seed")}),
        "seed": state(on={"seeded": go("run")}),
        "run": state(on={"built": go("test")}),
        "test": state(on={"passed": go("Completed")}),
        "Completed": state(type="final"),
    },
)

cases = (
    Case(
        "dbt-build",
        "Order dbt commands",
        "https://github.com/PrefectHQ/prefect/blob/d205e38bcb0603b0e3e78f6da060bacfd5d2aace/examples/run_dbt_with_prefect.py#L229-L257",
        "Profile creation precedes dependency installation, seeding, model execution and tests. The model tracks command order without running dbt.",
        machine,
        [
            ("ready", "create_dbt_profiles"),
            ("profiles", "deps"),
            ("built", "deps"),
            ("installed", "seed"),
            ("seeded", "run"),
            ("built", "test"),
            ("passed", "Completed"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
