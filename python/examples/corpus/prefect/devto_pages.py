"""Collect three article pages before export.

Run with python -m examples.corpus.prefect.devto_pages
"""

from xstate import state
from xstate import transition as go

from ..case import Case
from ._helpers import _flow


def _page(scope, enq):
    page = scope.context["page"]
    return go(
        "to_dataframe" if page == 3 else "fetch_page",
        context={
            "page": page + 1,
            "rows": scope.context["rows"] + scope.event["rows"],
        },
    )


machine = _flow(
    "fetch_page",
    {
        "fetch_page": state(on={"page": _page}),
        "to_dataframe": state(on={"converted": go("save_csv")}),
        "save_csv": state(on={"written": go("Completed")}),
        "Completed": state(type="final"),
    },
    page=1,
    rows=0,
)

cases = (
    Case(
        "devto-pages",
        "Collect three article pages before export",
        "https://github.com/PrefectHQ/prefect/blob/d205e38bcb0603b0e3e78f6da060bacfd5d2aace/examples/run_api_sourced_etl.py#L125-L154",
        "Three sequential fetches feed a dataframe and a CSV writer. The trace uses row counts and omits retries and file I/O.",
        machine,
        [
            ({"type": "page", "rows": 30}, "fetch_page"),
            ({"type": "page", "rows": 30}, "fetch_page"),
            ({"type": "page", "rows": 12}, "to_dataframe", {"rows": 72}),
            ("converted", "save_csv"),
            ("written", "Completed"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
