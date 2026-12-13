"""Wait for independent upstream tasks.

Run with python -m examples.corpus.prefect.task_dependencies
"""

from xstate import state
from xstate import transition as go

from ..case import Case
from ._helpers import _flow


def _wait_for_both(names, next_state):
    return state(
        type="parallel",
        states={
            name: state(
                initial="pending",
                states={
                    "pending": state(on={name: go("done")}),
                    "done": state(type="final"),
                },
            )
            for name in names
        },
        on_done=go(next_state),
    )


machine = _flow(
    "upstream",
    {
        "upstream": _wait_for_both(("a", "b"), "c"),
        "c": state(on={"c": go("d")}),
        "d": state(on={"d": go("Completed")}),
        "Completed": state(type="final"),
    },
)

cases = (
    Case(
        "task-dependencies",
        "Wait for independent upstream tasks",
        "https://github.com/PrefectHQ/prefect/blob/d205e38bcb0603b0e3e78f6da060bacfd5d2aace/docs/v3/how-to-guides/workflows/run-work-concurrently.mdx#L326-L359",
        "Tasks a and b may finish in either order. Task c waits for both, then d waits for c.",
        machine,
        [
            ("b", {"upstream": {"a": "pending", "b": "done"}}),
            ("c", {"upstream": {"a": "pending", "b": "done"}}),
            ("a", "c"),
            ("c", "d"),
            ("d", "Completed"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
