"""Recover a committed invoice job when the caller never got its receipt.

Use a fresh virtual environment with XState installed. The optional First Worker
example stores jobs by ID in SQLite so the restored actor can check the same
job after a separate worker process finishes. No account or server is needed. Only its standard
library modules run here, so skip the web server dependencies. From python/ in a POSIX shell, run

    url=https://github.com/primitivesystemsdev/examples/releases/download/python-worker-94b13c8f
    wheel=primitive_fastapi_forecast_demo-0.0.12-py3-none-any.whl
    sha=c665c846de26ef6bf7d94f356f125faaeb527d62a30742a388c83ee090ac0bd2
    python -m pip install --no-deps "$url/$wheel#sha256=$sha"
    python examples/lost_reply.py

Expect march to go from pending to succeeded with two matching invoices.
This stops an actor and keeps its JSON checkpoint in memory. For recovery
after a process exits, persist the ID before sending and store checkpoints
on durable storage. This offline demo deletes its queue on exit.
"""

import asyncio
import json
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from first_worker.app_jobs.jobs import Jobs

from xstate import Actor, Machine, state, transition


async def run(jobs: Jobs):
    # One synthetic account. In an app, authorize the owner again on each read.
    owner = 1
    submissions = 0

    def submit(key):
        nonlocal submissions
        submissions += 1
        jobs.submit(owner, key, {"payment": 125, "invoices": [50, 75, 100]})
        # The write committed. Leave the reply in flight until the caller stops.
        return asyncio.get_running_loop().create_future()

    def check(key):
        receipt = jobs.read(owner, key)
        if receipt is None:
            raise LookupError("No receipt. Check the account, queue and request ID.")
        return receipt

    report = Machine(
        {
            "id": "invoice",
            "version": "1",
            "initial": "waiting",
            "states": {
                "waiting": state(
                    invoke={
                        "src": "receipt",
                        "input": "march",
                        "onDone": lambda scope, enq: transition(
                            "received", context={"receipt": scope.event["output"]}
                        ),
                    }
                ),
                "received": state(type="final", output=lambda scope: scope.context["receipt"]),
            },
        },
        actors={"receipt": submit},
    )

    with Actor(report) as caller:
        saved = json.dumps(caller.get_persisted_snapshot())

    # Restoring restarts the unfinished invocation with its saved input.
    # Bind it to a lookup so even repeated restores cannot submit a job.
    recovery = report.provide(actors={"receipt": check})

    async def recover():
        with Actor.restore(recovery, json.loads(saved)) as resumed:
            receipt = await resumed.result(timeout=5)
            print(receipt["id"], receipt["state"], flush=True)
            return receipt

    pending = await recover()
    if pending["state"] != "pending":
        raise RuntimeError("Expected one pending job before starting the worker.")

    await asyncio.to_thread(
        subprocess.run,
        [sys.executable, "-P", "-m", "first_worker.app_jobs", "work", str(jobs.path)],
        check=True,
        timeout=10,
    )
    finished = await recover()
    assert submissions == 1
    assert finished["state"] == "succeeded"
    assert finished["result"] == {"minimumInvoices": 2}
    print("Minimum invoices =", finished["result"]["minimumInvoices"])


if __name__ == "__main__":
    with TemporaryDirectory() as directory:
        queue = Jobs(Path(directory).resolve() / "jobs.sqlite")
        queue.init()
        asyncio.run(run(queue))
