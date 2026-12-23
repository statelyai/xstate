"""Comparing Python state machines

Run python -m examples.corpus --list to find a machine. Each machine has one Python module.
The package docstrings compare the library APIs. See examples/comparison.py for the native implementations.

Run the corpus

From the repository root with Python 3.11 or later, run the following commands. These examples use the local XState package and the standard library.

python -m examples.corpus --list
python -m examples.corpus --index
python -m examples.corpus automat/payment
python -m examples.corpus wild/twisted
python -m examples.corpus sismic --restore
python -m examples.corpus --restore


A single case prints its source, assumptions, initial snapshot and a line for each event. Each step checks the expected state value and any listed context fields. The `--restore` option starts every step from a JSON checkpoint. The test suite also compares each restored trace with uninterrupted replay.

Which API fits the work

| Library and version exercised | Prefer it for | What changes in XState Python | Cases |
| --- | --- | --- | ---: |
| transitions 0.9.3 | Attaching triggers to existing objects or generating diagrams | Call a fixed `send` method. Keep a separate actor per instance. | 20 |
| python-statemachine 3.2.2 | Declarative Python classes, hierarchical charts, validators and SCXML | Rework callbacks into pure handlers and deferred effects. XState needs its own JSON format. | 20 |
| Sismic 1.7.0 | YAML charts, interpreter steps, contracts and property monitors | Write expressions in Python and specify the ordering of shared updates explicitly. | 17 |
| Automat 25.4.16 | Typed protocol methods and state-specific data | Events become data. Callers can inspect snapshots and check whether an event is handled. | 16 |
| Statesman 1.0.5 | Awaitable methods, enum states and lifecycle callbacks | Invoke async work from a state. Pass action arguments explicitly. | 18 |
| django-fsm 5.0.2 | Model fields, method permissions and ORM integration | The application owns authorization and database transactions. | 16 |
| Prefect 3.9.8 | Scheduling tasks, caching results and coordinating workers | Model the decisions and supply task outcomes. Execution needs a host. | 18 |
| LangGraph 1.3.3 | Tool loops, state reducers, interrupts and checkpointed threads | Represent node outcomes as events. Model the waiting states and the merge policy. | 20 |
| Independent projects | Studying concrete application and protocol behaviors | Each port models a bounded part of a larger system. | 20 |

XState fits applications that need to share a MachineJSON definition with JavaScript, explore possible event sequences, or run the same decision logic under different actor hosts. The repository compatibility guide lists the current limits.

What the comparison showed

- Check the semantics of refusal. In `automat/remote`, pressing the button while the door is opening raises in Automat. The XState port ignores it. In `django-fsm/staff`, a rejected command carries a reason. Use `snapshot.check(event)` when the caller must distinguish these outcomes.
- Specify the order of parallel writes. In `sismic/writer`, closing two styles produces different text in the two interpreters. The replay notes show both results. A single handler can impose the required order.
- Separate execution from decisions. In `prefect/http-retry` the machine decides whether to retry. In `langgraph/plan-execute` it decides whether to replan. The supplied events stand in for HTTP calls and model responses. Neither trace tests task scheduling or storage durability.

Repeat the native comparison

The comparison program submits a draft, requests a revision, resubmits it, and approves it. Each implementation must produce `review → draft → review → approved`. The nine implementations produced that sequence on Python 3.12. This checks one valid path. It does not compare throughput, deployment cost, or invalid-input behavior.

Use isolated environments to keep these dependencies out of the core package. The Prefect command runs a flow with four tasks and can start a temporary server.

uv run --no-project --python 3.12 --with . examples/comparison.py xstate
uv run --no-project --python 3.12 --with transitions==0.9.3 --with python-statemachine==3.2.2 --with django-fsm==5.0.2 --with automat==25.4.16 --with statesman==1.0.5 --with sismic==1.7.0 examples/comparison.py transitions python-statemachine django-fsm automat statesman sismic
uv run --no-project --python 3.12 --with langgraph==1.3.3 examples/comparison.py langgraph
PREFECT_SERVER_ANALYTICS_ENABLED=false uv run --no-project --python 3.12 --with prefect==3.9.8 examples/comparison.py prefect


Automat returns the destination name through each method. Sismic keeps an ordinary leaf active so its name remains observable. The Prefect task computes the next stage from a table. LangGraph routes one graph invocation per input. The workflow examples supply the transition rules that a state-machine library would normally enforce.

Sources and scope

The scenarios are original Python translations of upstream documentation, tests, tutorials and public application code. Each scenario includes the exact source revision and lines. Notebook links refer to the underlying JSON. The source revisions can differ from the package versions in the native comparison.

The counts refer to scenarios. Several share a definition or domain. The transitions collection includes two official GUI examples. The Statesman collection includes three scenarios from Servo's optimizer test double. The independent set covers 20 other repositories, including Twisted, Django Oscar, Celery, SQLAlchemy and Starlette. Some use a state-machine package. Others implement state transitions directly.

The 649 event steps test the expected behavior of the translations. Only the small shared comparison runs all nine native APIs. See each library guide for the details a port omits.
"""
