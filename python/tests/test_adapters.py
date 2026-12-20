import pytest

from xstate import Machine


@pytest.fixture
def machine():
    return Machine(
        {
            "id": "test",
            "initial": "a",
            "states": {
                "a": {"on": {"GO": {"target": "b"}}},
                "b": {"on": {"FINISH": {"target": "c"}}},
                "c": {"type": "final"},
            },
        }
    )


def test_pykka(machine):
    pytest.importorskip("pykka")
    from xstate.adapters.pykka import PykkaMachine

    actor = PykkaMachine.start(machine)
    try:
        assert actor.ask("GO", timeout=5)["value"] == "b"
        checkpoint = actor.proxy().checkpoint().get(timeout=5)
    finally:
        actor.stop()
    resumed = PykkaMachine.start(machine, checkpoint=checkpoint)
    try:
        assert resumed.ask({"type": "FINISH"}, timeout=5)["status"] == "done"
    finally:
        resumed.stop()


def test_ray(machine):
    ray = pytest.importorskip("ray")
    from xstate.adapters.ray import RayMachine

    ray.init(address="local", num_cpus=1, include_dashboard=False)
    try:
        actor = RayMachine.remote(machine)
        assert ray.get(actor.send.remote("GO"), timeout=30)["value"] == "b"
        checkpoint = ray.get(actor.checkpoint.remote(), timeout=10)
        ray.kill(actor)
        resumed = RayMachine.remote(machine, checkpoint=checkpoint)
        assert ray.get(resumed.send.remote({"type": "FINISH"}), timeout=30)["status"] == "done"
        ray.get(resumed.stop.remote(), timeout=10)
    finally:
        ray.shutdown()
