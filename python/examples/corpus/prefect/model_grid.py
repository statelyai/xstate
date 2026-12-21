"""Select the best model across datasets.

Run with python -m examples.corpus.prefect.model_grid
"""

from xstate import state
from xstate import transition as go

from ..case import Case
from ._helpers import _flow


def _score(scope, enq):
    pair = scope.event["pair"]
    if pair not in scope.context["pending"]:
        return None
    pending = [job for job in scope.context["pending"] if job != pair]
    patch = {"pending": pending}
    if scope.event["score"] > scope.context["score"]:
        patch.update(best=pair, score=scope.event["score"])
    return go(None if pending else "Completed", context=patch)


machine = _flow(
    "train_model",
    {"train_model": state(on={"scored": _score}), "Completed": state(type="final")},
    pending=[
        f"{dataset}/{kind}"
        for dataset in ("orders", "products", "customers")
        for kind in ("random_forest", "gradient_boosting")
    ],
    score=-1,
)

cases = (
    Case(
        "model-grid",
        "Select the best model across datasets",
        "https://github.com/PrefectHQ/prefect/blob/d205e38bcb0603b0e3e78f6da060bacfd5d2aace/docs/v3/how-to-guides/workflows/run-work-concurrently.mdx#L463-L490",
        "The flow maps two models over three datasets. Fixed scores replace random training results. The reducer tracks the leader until all six arrive.",
        machine,
        [
            ({"type": "scored", "pair": "orders/random_forest", "score": 0.4}, "train_model"),
            ({"type": "scored", "pair": "products/random_forest", "score": 0.9}, "train_model"),
            ({"type": "scored", "pair": "orders/gradient_boosting", "score": 0.5}, "train_model"),
            (
                {"type": "scored", "pair": "customers/gradient_boosting", "score": 0.6},
                "train_model",
            ),
            ({"type": "scored", "pair": "products/gradient_boosting", "score": 0.7}, "train_model"),
            (
                {"type": "scored", "pair": "customers/random_forest", "score": 0.2},
                "Completed",
                {"best": "products/random_forest", "score": 0.9},
            ),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
