"""One review cycle implemented in the native API of each package."""

import argparse
import asyncio
from importlib.metadata import version
from typing import Protocol, TypedDict

EVENTS = ("submit", "revise", "submit", "approve")
EXPECTED = ["review", "draft", "review", "approved"]
EDGES = [
    ("submit", "draft", "review"),
    ("revise", "review", "draft"),
    ("approve", "review", "approved"),
]
STATES = ["draft", "review", "approved"]


def xstate_review():
    from xstate import Machine

    machine = Machine(
        {
            "initial": "draft",
            "states": {
                "draft": {"on": {"submit": {"target": "review"}}},
                "review": {
                    "on": {"revise": {"target": "draft"}, "approve": {"target": "approved"}}
                },
                "approved": {"type": "final"},
            },
        }
    )
    snapshot, _ = machine.initial()
    for event in EVENTS:
        snapshot, _ = machine.transition(snapshot, event)
        yield snapshot.value


def transitions_review():
    from transitions import Machine

    doc = Machine(
        states=STATES, initial="draft", transitions=list(map(list, EDGES)), auto_transitions=False
    )
    for event in EVENTS:
        doc.trigger(event)
        yield doc.state


def statemachine_review():
    from statemachine import State, StateMachine

    class Document(StateMachine):
        draft = State(initial=True)
        review = State()
        approved = State(final=True)
        submit = draft.to(review)
        revise = review.to(draft)
        approve = review.to(approved)

    doc = Document()
    for event in EVENTS:
        doc.send(event)
        yield doc.current_state_value


def django_review():
    from django_fsm import State

    class Document:
        stage = State(states=STATES, default="draft")

        @stage.transition(source="draft", target="review")
        def submit(self):
            pass

        @stage.transition(source="review", target="draft")
        def revise(self):
            pass

        @stage.transition(source="review", target="approved")
        def approve(self):
            pass

    doc = Document()
    for event in EVENTS:
        getattr(doc, event)()
        yield doc.stage


def automat_review():
    from automat import TypeMachineBuilder

    class Document(Protocol):
        def submit(self) -> str: ...
        def revise(self) -> str: ...
        def approve(self) -> str: ...

    builder = TypeMachineBuilder(Document, object)
    draft, review, approved = [builder.state(name) for name in STATES]
    draft.upon(Document.submit).to(review).returns("review")
    review.upon(Document.revise).to(draft).returns("draft")
    review.upon(Document.approve).to(approved).returns("approved")
    doc = builder.build()(object())
    for event in EVENTS:
        yield getattr(doc, event)()


def statesman_review():
    from statesman import Event, State, StateMachine

    async def run():
        states = {name: State(name) for name in STATES}
        doc = StateMachine(
            states=list(states.values()),
            state=states["draft"],
            events=[
                Event(name=name, sources=[states[src]], target=states[dest])
                for name, src, dest in EDGES
            ],
        )
        trace = []
        for event in EVENTS:
            await doc.trigger_event(event)
            trace.append(doc.state.name)
        return trace

    return asyncio.run(run())


def sismic_review():
    from sismic.interpreter import Interpreter
    from sismic.io import import_from_yaml

    chart = import_from_yaml(
        text="""
statechart:
  name: Document
  root state:
    name: document
    initial: draft
    states:
      - name: draft
        transitions:
          - {event: submit, target: review}
      - name: review
        transitions:
          - {event: revise, target: draft}
          - {event: approve, target: approved}
      - name: approved
"""
    )
    interpreter = Interpreter(chart)
    interpreter.execute()
    for event in EVENTS:
        interpreter.queue(event)
        interpreter.execute()
        yield interpreter.configuration[-1]


def prefect_review():
    from prefect import flow, task

    @task
    def advance(stage: str, event: str) -> str:
        return next(dest for name, src, dest in EDGES if name == event and stage == src)

    @flow
    def review_cycle():
        stage = "draft"
        trace = []
        for event in EVENTS:
            stage = advance(stage, event)
            trace.append(stage)
        return trace

    return review_cycle()


def langgraph_review():
    from langgraph.graph import END, START, StateGraph

    class Document(TypedDict):
        stage: str
        event: str

    builder = StateGraph(Document)
    for name in STATES:
        builder.add_node(name, lambda data, dest=name: {"stage": dest})

    def route(data):
        return next(
            dest for name, src, dest in EDGES if name == data["event"] and src == data["stage"]
        )

    builder.add_conditional_edges(START, route)
    for name in STATES:
        builder.add_edge(name, END)
    graph = builder.compile()
    stage = "draft"
    for event in EVENTS:
        stage = graph.invoke({"stage": stage, "event": event})["stage"]
        yield stage


RUNNERS = {
    "xstate": xstate_review,
    "transitions": transitions_review,
    "python-statemachine": statemachine_review,
    "django-fsm": django_review,
    "automat": automat_review,
    "statesman": statesman_review,
    "sismic": sismic_review,
    "prefect": prefect_review,
    "langgraph": langgraph_review,
}

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("packages", nargs="+", choices=RUNNERS)
    for package in parser.parse_args().packages:
        trace = list(RUNNERS[package]())
        if trace != EXPECTED:
            raise AssertionError((package, trace, EXPECTED))
        distribution = "statelyai-xstate" if package == "xstate" else package
        print(package, version(distribution), trace)
