"""Delegate a hotel request and return control.

Run with python -m examples.corpus.langgraph.hotel_assistant
"""

from ..case import Case
from ._helpers import _graph

machine = _graph(
    "primary_assistant",
    {
        "primary_assistant": {"hotel": "enter_book_hotel", "answer": "END"},
        "enter_book_hotel": {"entered": "book_hotel"},
        "book_hotel": {
            "safe": "book_hotel_safe_tools",
            "sensitive": "book_hotel_sensitive_tools",
            "escalate": "leave_skill",
            "answer": "END",
        },
        "book_hotel_safe_tools": {"result": "book_hotel"},
        "book_hotel_sensitive_tools": {"result": "book_hotel"},
        "leave_skill": {"returned": "primary_assistant"},
    },
)

cases = (
    Case(
        "hotel-assistant",
        "Delegate a hotel request and return control",
        "https://github.com/langchain-ai/langgraph/blob/23961cff61a42b52525f3b20b4094d8d2fba1744/docs/docs/tutorials/customer-support/customer-support.ipynb#L3671-L3820",
        "This slice follows the hotel skill. Tool categories arrive as events. The trace omits the other skills, interrupts and booking APIs.",
        machine,
        [
            ("hotel", "enter_book_hotel"),
            ("entered", "book_hotel"),
            ("safe", "book_hotel_safe_tools"),
            ("result", "book_hotel"),
            ("escalate", "leave_skill"),
            ("returned", "primary_assistant"),
            ("answer", "END"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
