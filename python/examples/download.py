"""Invoke an async operation and handle a timeout."""

import asyncio

from xstate import Actor, Enqueue, Machine, Scope, state, transition


async def download(name: str) -> str:
    await asyncio.sleep(0)
    return f"{name}.csv"


def received(scope: Scope, enq: Enqueue) -> dict:
    return transition("saved", context={"file": scope.event["output"]})


job = Machine(
    {
        "initial": "downloading",
        "context": lambda scope: {"name": scope.input},
        "states": {
            "downloading": state(
                invoke={
                    "src": "download",
                    "input": lambda scope: scope.context["name"],
                    "onDone": received,
                    "onError": transition("failed"),
                },
                after={5000: transition("failed")},
            ),
            "saved": state(type="final", output=lambda scope: scope.context["file"]),
            "failed": state(type="final", output="Download failed"),
        },
    },
    actors={"download": download},
)


async def main():
    with Actor(job, input="report") as actor:
        print(await actor.result())


if __name__ == "__main__":
    asyncio.run(main())
