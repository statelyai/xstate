"""Limit inference per worker.

Run with python -m examples.corpus.prefect.gpu_slot
"""

from xstate import state
from xstate import transition as go

from ..case import Case
from ._helpers import _flow

machine = _flow(
    "download_image",
    {
        "download_image": state(on={"downloaded": go("waiting")}),
        "waiting": state(
            on={
                "grant": lambda s, enq: (
                    go("run_ml_model", context={"occupied": True})
                    if s.event["worker"] == s.context["worker"]
                    else None
                )
            }
        ),
        "run_ml_model": state(on={"predicted": go("save_results", context={"occupied": False})}),
        "save_results": state(on={"saved": go("Completed")}),
        "Completed": state(type="final"),
    },
    worker="west",
    occupied=False,
)

cases = (
    Case(
        "gpu-slot",
        "Limit inference per worker",
        "https://github.com/PrefectHQ/prefect/blob/d205e38bcb0603b0e3e78f6da060bacfd5d2aace/examples/per_worker_task_concurrency.py#L81-L120",
        "Only the model task occupies a worker GPU slot. A host supplies the grant and handles other workers.",
        machine,
        [
            ("downloaded", "waiting"),
            ({"type": "grant", "worker": "east"}, "waiting"),
            ({"type": "grant", "worker": "west"}, "run_ml_model", {"occupied": True}),
            ("predicted", "save_results", {"occupied": False}),
            ("saved", "Completed"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
