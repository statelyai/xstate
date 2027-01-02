"""Pure run-to-completion statechart interpreter."""

from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass, replace
from typing import TYPE_CHECKING, Any, Literal, overload

if TYPE_CHECKING:
    from .machine import Machine, Step

from ._chart import Chart, Path, ancestors, many, under
from ._effects import Effects, OwnedEffect, arguments, resolve, run_handler
from .model import Effect, Scope, Snapshot, event_patterns

LiveStep = tuple[Snapshot, list[OwnedEffect]]


@dataclass
class _Move:
    source: Path
    result: dict
    targets: list[Path]
    exits: set[Path]
    claims: set[Path]


class Engine(Chart):
    def __init__(self, machine: Machine) -> None:
        self.machine = machine
        super().__init__(machine.config)
        self.limit = machine.config.get("options", {}).get("maxIterations", 10000)

    def initial(self, input: Any) -> Step:
        return self._initial(input)

    def initial_live(self, input: Any) -> LiveStep:
        if self.machine._validate:
            self.machine._validate("input", input)
        return self.machine._checked(self._initial(input, owned=True))

    def _initial(self, input, *, owned=False):
        input = self.machine._input(input)
        event = {"type": "xstate.init", "input": input}
        context = resolve(self.machine.config.get("context", {}), Scope({}, event, input))
        turn = _Turn(
            self, Snapshot({}, deepcopy(self.machine._context(context))), event, initial=True
        )
        turn.enter({(): None})
        return turn.settle(owned=owned)

    def transition(self, snapshot: Snapshot, event: dict[str, Any]) -> Step:
        return self._run(_Turn(self, snapshot, event), snapshot, event)

    def transition_live(self, snapshot: Snapshot, event: dict[str, Any]) -> LiveStep:
        if snapshot.status != "active":
            return snapshot, []
        if self.machine._validate:
            self.machine._validate("event", event)
        turn = _Turn(self, snapshot, event)
        try:
            step = self._run(turn, snapshot, event, owned=True)
        except Exception as error:
            if turn.source is None:
                raise
            return self.recover(snapshot, error, turn.source, owned=True)
        return self.machine._checked(step)

    @overload
    def recover(
        self,
        snapshot: Snapshot,
        error: Exception,
        source: str | None = None,
        *,
        owned: Literal[True],
    ) -> LiveStep: ...
    @overload
    def recover(
        self,
        snapshot: Snapshot,
        error: Exception,
        source: str | None = None,
        *,
        owned: Literal[False] = False,
    ) -> Step: ...
    def recover(self, snapshot, error, source=None, *, owned=False):
        """Discard failed work and select an error handler on the original configuration."""
        path = self.ids.get(source, ())
        event = {"type": "xstate.error.execution", "error": error, "stateId": source}
        turn = _Turn(self, snapshot, event)
        for parent in ancestors(path):
            if "onError" not in self.nodes[parent]:
                continue
            move = turn.match(parent, False, recovery=True)
            if move:
                turn.take([move])
                return self.machine._checked(turn.settle(owned=owned))
        raise error

    def _run(self, turn, snapshot, event, *, owned=False):
        moves = turn.select()
        if not moves and not turn.rejections:
            if event["type"] == "xstate.error.actor":
                return replace(snapshot, status="error", error=event.get("error")), []
            return snapshot, []
        if turn.rejections:
            turn.effects.append(
                Effect(
                    "emit",
                    {
                        "event": {
                            "type": "xstate.rejection",
                            "event": event,
                            "rejections": turn.rejections,
                        }
                    },
                )
            )
        if moves:
            turn.take(moves)
        return turn.settle(owned=owned)

    def check(self, snapshot: Snapshot, event: dict[str, Any]) -> dict[str, Any]:
        if snapshot.status != "active":
            return {"status": "unhandled"}
        turn = _Turn(self, snapshot, event)
        accepted = bool(turn.select())
        if turn.rejections:
            return {"status": "partial" if accepted else "rejected", "rejections": turn.rejections}
        return {"status": "accepted" if accepted else "unhandled"}

    def can(self, snapshot, event):
        return self.check(snapshot, event)["status"] in ("accepted", "partial")


_ACTOR_HANDLERS = {
    "xstate.done.actor": "onDone",
    "xstate.error.actor": "onError",
    "xstate.timeout.actor": "onTimeout",
    "xstate.snapshot.actor": "onSnapshot",
    "xstate.rejection.actor": "onRejection",
}


class _Turn:
    """One external event, its eventless transitions, and its FIFO of internal events."""

    def __init__(self, chart: Engine, snapshot: Snapshot, event: dict, initial=False):
        self.chart = chart
        self.event = event
        self.source: str | None = None
        self.active = set() if initial else chart.active(snapshot.value)
        self.context = snapshot.context
        self._payload_event: dict | None = None
        self.inputs = snapshot.inputs.copy()
        self.outputs = snapshot.outputs.copy()
        self.history = snapshot.history.copy()
        self.effects = Effects(chart.machine)
        self.rejections: list[dict] = []
        self.generations: dict[str, int] = {}
        self.done = False
        self.output = None

    def snapshot(self):
        return Snapshot(
            self.chart.value(self.active),
            self.context,
            status="done" if self.done else "active",
            output=self.chart.machine._output(self.output) if self.done else self.output,
            inputs=self.inputs.copy(),
            history=self.history.copy(),
            outputs=self.outputs.copy(),
            tags=self.chart.tags(self.active),
            _machine=self.chart.machine,
        )

    def scope(self, path):
        if self.event is not self._payload_event:
            self._payload = self.chart.machine._payload(self.event)
            self._payload_event = self.event
        return Scope(self.context, self._payload, self.inputs.get(self.chart.names[path]))

    def settle(self, *, owned=False):
        cursor = 0
        steps = 0
        while not self.done:
            moves = self.select(always=True)
            if not moves:
                if cursor == len(self.effects.raised):
                    break
                self.event = self.effects.raised[cursor]
                cursor += 1
                moves = self.select()
            if moves:
                steps += 1
                if steps > self.chart.limit:
                    raise RuntimeError(
                        f"Exceeded maxIterations ({self.chart.limit}) at {self.chart.value(self.active)}"
                    )
                self.take(moves)
        snapshot = self.snapshot()
        for name, predicate in self.chart.machine.config.get("invariants", {}).items():
            if not predicate(snapshot):
                raise ValueError(f"Invariant {name!r} failed")
        return snapshot, self.effects.settle(owned=owned)

    def guard(self, guard):
        if callable(guard):
            return guard()
        if isinstance(guard, str):
            guard = {"type": guard}
        name, params = guard["type"], guard.get("params")
        if name == "@xstate.not":
            return not self.guard(params["guard"])
        if name == "@xstate.stateIn":
            return self.chart.ids.get(params["stateId"].removeprefix("#")) in self.active
        implementation = self.chart.machine.guards.get(name)
        if implementation is None:
            raise ValueError(f"Unknown guard {name!r}")
        args, kwargs = arguments(guard)
        return implementation(*args, **kwargs)

    def candidates(self, path):
        state = self.chart.nodes[path]
        event = self.event
        kind = event["type"]
        if kind in _ACTOR_HANDLERS:
            invocation = self.chart.invokes[path].get(event.get("actorId", ""), {})
            yield invocation.get(_ACTOR_HANDLERS[kind])
        if kind == "xstate.error.actor":
            owner = next(
                (p for p in self.active if event.get("actorId") in self.chart.invokes[p]), ()
            )
            if under(owner, path):
                yield state.get("onError")
        if self.chart.names[path] == event.get("stateId"):
            if kind == "xstate.done.state":
                if event.get("generation") == self.generations.get(self.chart.names[path], 0):
                    yield state.get("onDone")
            if kind == "xstate.timeout.state":
                yield state.get("onTimeout")
            if kind == "xstate.after":
                after = state.get("after", {})
                key = event.get("delay")
                yield after.get(key, after.get(str(key)))
        handlers = state.get("on", {})
        for key in event_patterns(kind):
            if key in handlers:
                if handlers[key] is None:
                    yield False
                    return
                yield handlers[key]

    def match(self, path, always, recovery=False):
        """The first transition of the state that applies: a move, False if the
        event is refused, or None."""
        move = next(self.matches(path, always, recovery), None)
        if move is None and always and self.chart.kind[path] == "choice":
            raise ValueError(f"No matching choice at {self.chart.names[path]!r}")
        return move

    def taken_join(self, path):
        """The move of a join beside this parallel state whose regions all wait."""
        chart = self.chart
        for join in chart.joins.get(path, ()):
            if all(waiting in self.active for waiting in chart.waiting[join].values()):
                target = chart.resolve(join, chart.nodes[join]["target"])
                if chart.kind[target] == "join":
                    target = chart.targets(path, "#" + chart.names[target])[0]
                result = {
                    "target": chart.nodes[join]["target"],
                    "_targets": [target],
                    # Without it, a target inside the parallel state would not leave it.
                    "reenter": under(target, path),
                    "_join": join,
                }
                return self.move(path, result)
        return None

    def awaited(self, move):
        """The join that a move leads to. Its source waits for the other regions."""
        if not move or "_join" in move.result or len(move.targets) != 1:
            return None
        return self.chart.waiting_for.get(move.targets[0])

    def matches(self, path, always, recovery=False):
        """Every transition of the state that applies, in order. False ends them:
        the event is refused."""
        state = self.chart.nodes[path]
        options = [state.get("choice", state.get("always"))] if always else self.candidates(path)
        if recovery:
            options = [state["onError"]]
        if always and not recovery and (move := self.taken_join(path)):
            yield move
        scope = self.scope(path)
        for group in options:
            if group is False:
                yield False
                return
            for handler in many(group):
                result = (
                    resolve(handler, scope)
                    if always and "choice" in state
                    else run_handler(handler, scope, self.chart.machine)
                )
                if self.chart.kind[path] == "choice" and (not result or "target" not in result):
                    raise ValueError("A choice must return a target")
                if result is None:
                    continue
                if isinstance(result, str):
                    result = {"target": result}
                if not isinstance(result, dict):
                    raise TypeError("Expected synchronous transition result (dict or None)")
                if any(
                    k not in self.event or self.event[k] != v
                    for k, v in result.get("matches", {}).items()
                ):
                    continue
                if "when" in result and not self.guard(result["when"]):
                    continue
                if "guard" in result and not self.guard(result["guard"]):
                    continue
                if "reject" in result:
                    if not result["reject"] or result.keys() & {
                        "actions",
                        "effects",
                        "input",
                        "reenter",
                        "context",
                        "target",
                    }:
                        raise ValueError("A rejection requires reasons and cannot update state")
                    self.rejections.append(
                        {"source": self.chart.names[path], "reasons": result["reject"]}
                    )
                    yield False
                    return
                move = self.move(path, result)
                if (callable(handler) or "choice" in state) and self.awaited(move):
                    raise ValueError(
                        f"Invalid join: a function or choice in {self.chart.names[path]!r} "
                        "returned it. Use a transition object, or return a state that leads to it."
                    )
                yield move

    def route(self):
        target = self.event.get("to")
        if not isinstance(target, str) or not target.startswith("#"):
            return []
        path = self.chart.ids.get(target[1:])
        if not path or "id" not in self.chart.nodes[path]:
            return []
        result = resolve(self.chart.nodes[path].get("route"), self.scope(path))
        if result is None or result is False:
            return []
        if result is True:
            result = {}
        if "guard" in result and not self.guard(result["guard"]):
            return []
        source = next(p for p in ancestors(path) if p in self.active)
        return [self.move(source, {"reenter": source == path, **result, "target": target})]

    def ready_joins(self, blocked):
        """The joins whose `always` transitions can be taken now: every region
        that leads to the join waits at it or has such a transition. At most one
        per parallel state, so that its regions never leave for different joins."""
        chart = self.chart
        arrivals: dict[Path, set[Path]] = {}

        def arrive(join, node):
            for region, waiting in chart.waiting[join].items():
                if node == waiting or under(node, region):
                    arrivals.setdefault(join, set()).add(region)

        for leaf in sorted(self.active, key=chart.order.__getitem__):
            if chart.children[leaf]:
                continue
            if leaf in chart.waiting_for:
                arrive(chart.waiting_for[leaf], leaf)
                continue
            for path in ancestors(leaf):
                stop = False
                self.source = chart.names[path]
                for move in self.matches(path, True):
                    join = self.awaited(move)
                    if join is None:
                        stop = True
                        break
                    arrive(join, path)
                self.source = None
                if stop:
                    break
        ready, owners = set(), set()
        for join in sorted(arrivals, key=chart.order.__getitem__):
            owner = next(iter(chart.waiting[join]))[:-1]
            if (
                join not in blocked
                and len(arrivals[join]) == len(chart.waiting[join])
                and owner not in owners
            ):
                ready.add(join)
                owners.add(owner)
        return ready

    def select_with_joins(self):
        """Eventless transitions in a machine that has joins."""
        chart = self.chart
        # A selected transition can remove an arrival that a join needs, by
        # conflicting with it or by leaving the waiting state. That join is then
        # blocked for this step, so that its other regions stay in place.
        blocked: set[Path] = set()
        while True:
            ready = self.ready_joins(blocked)
            moves = self.select(always=True, ready=ready)
            incomplete = None
            for join in sorted(ready, key=chart.order.__getitem__):
                arrived = {chart.region(m.source, join) for m in moves if self.awaited(m) == join}
                if arrived and any(
                    any(waiting in m.exits for m in moves)
                    if waiting in self.active
                    else region not in arrived
                    for region, waiting in chart.waiting[join].items()
                ):
                    incomplete = join
                    break
            if incomplete is None:
                return moves
            blocked.add(incomplete)

    def select(self, always=False, ready=None):
        if not always and self.event["type"] == "xstate.route":
            return self.route()
        if always and ready is None and self.chart.waiting:
            return self.select_with_joins()
        if ready is not None:
            return self.select_ready(ready)
        chosen: list[_Move] = []
        cache: dict[Path, _Move | bool | None] = {}
        for leaf in sorted(self.active, key=self.chart.order.__getitem__):
            if self.chart.children[leaf]:
                continue
            for path in ancestors(leaf):
                if path in cache:
                    if cache[path] is not None:
                        break
                    continue
                self.source = self.chart.names[path]
                move = cache[path] = self.match(path, always)
                self.source = None
                if move is None:
                    continue
                if move:
                    conflicts = [m for m in chosen if m.claims & move.claims]
                    if all(under(path, m.source) for m in conflicts):
                        chosen = [m for m in chosen if m not in conflicts]
                        chosen.append(move)
                break
        return chosen

    def select_ready(self, ready):
        chart = self.chart
        chosen: list[_Move] = []
        for leaf in sorted(self.active, key=chart.order.__getitem__):
            if chart.children[leaf]:
                continue
            # Once every region of a join waits, nothing inside the parallel state
            # can come before it: the effects of the arrivals already ran.
            start = next(
                (
                    p
                    for p in reversed(list(ancestors(leaf[:-1])))
                    if any(
                        all(w in self.active for w in chart.waiting[join].values())
                        for join in chart.joins.get(p, ())
                    )
                ),
                leaf,
            )
            for path in ancestors(start):
                found = None
                self.source = chart.names[path]
                for move in self.matches(path, True):
                    join = self.awaited(move)
                    # Until the join can be taken, the source stays active and its
                    # other eventless transitions remain candidates.
                    if join is not None and (leaf in chart.waiting_for or join not in ready):
                        continue
                    found = move
                    break
                self.source = None
                if found is None:
                    continue
                if found:
                    conflicts = [m for m in chosen if m.claims & found.claims]
                    if found not in chosen and all(under(path, m.source) for m in conflicts):
                        chosen = [m for m in chosen if m not in conflicts]
                        chosen.append(found)
                break
        return chosen

    def move(self, source, result):
        if "target" not in result:
            return _Move(source, result, [], set(), set())
        chart = self.chart
        targets = result.get("_targets") or chart.targets(source, result["target"])
        reenter = result.get("reenter", False)
        if not reenter and targets == [source] and not chart.children[source]:
            # An atomic self-target neither exits nor enters a state, so it
            # must not enter the source again if another move exits it.
            return _Move(source, result, [], set(), set())
        effective = self.effective(targets)

        def narrow(domain, paths):
            # A transition confined to one region leaves sibling regions active.
            while chart.kind[domain] == "parallel":
                region = next(
                    (c for c in chart.children[domain] if all(under(t, c) for t in paths)), None
                )
                if region is None:
                    break
                domain = region
            return domain

        # A history target that restores the source exits and re-enters it.
        restores = source in effective and any(chart.kind[t] == "history" for t in targets)
        whole = False
        if not restores and all(under(t, source) for t in effective):
            domain = source if reenter else narrow(source, effective)
        else:
            both = [*effective, source]
            shared = (
                next(
                    (
                        p
                        for p in ancestors(both[0][:-1])
                        if all(t != p and under(t, p) for t in both[1:])
                    ),
                    None,
                )
                if both[0]
                else None
            )
            if shared is None:
                # No common ancestor below the root: a root transition.
                whole = reenter
                domain = () if reenter else narrow((), effective)
            elif chart.kind[shared] == "parallel" and narrow(shared, both) == shared:
                # Crossing regions exits the parallel state itself.
                outer = next(
                    (p for p in ancestors(shared[:-1]) if shared and chart.kind[p] == "compound"),
                    None,
                )
                whole = outer is None
                domain = () if whole else outer
            else:
                domain = shared if reenter else narrow(shared, effective)
        exits = {p for p in self.active if whole or (p != domain and under(p, domain))}
        if reenter and domain == source:
            exits.add(domain)
        # A transition that exits nothing but would enter its narrowed domain
        # still conflicts with one that exits that state.
        claims = exits or ({domain} if domain != source else set())
        return _Move(source, result, targets, exits, claims)

    def effective(self, targets, seen=frozenset()):
        chart = self.chart
        paths = []
        for t in targets:
            if chart.kind[t] not in ("history", "fork"):
                paths.append(t)
                continue
            if t in seen:
                raise ValueError("History target cycle")
            # A fork always leads to its targets, a history state only by default.
            remembered = chart.kind[t] == "history" and self.history.get(chart.names[t])
            paths += (
                [chart.ids[name] for name in remembered]
                if remembered
                else self.effective(chart.targets(t, chart.nodes[t]["target"]), seen | {t})
            )
        return paths

    def take(self, moves):
        checks = [check for m in moves for check in m.result.get("ensures", {}).items()]
        before = self.snapshot() if checks else None
        exits = set().union(*(m.exits for m in moves))
        taken = {m.source: m.result["_join"] for m in moves if "_join" in m.result}

        def remember(q):
            # A region that waited at the join being taken is remembered as the
            # region itself: its waiting state would take the join again.
            waits = self.chart.waiting_for.get(q)
            return q[:-1] if waits is not None and waits == taken.get(q[:-2]) else q

        for p in exits:
            for key in self.chart.nodes[p].get("states", {}):
                child = (*p, key)
                if self.chart.kind[child] == "history":
                    deep = self.chart.nodes[child].get("history") == "deep"
                    remembered = [
                        q
                        for q in self.active
                        if q != p
                        and under(q, p)
                        and (not self.chart.children[q] if deep else q[:-1] == p)
                    ]
                    self.history[self.chart.names[child]] = [
                        self.chart.names[remember(q)]
                        for q in sorted(remembered, key=self.chart.order.__getitem__)
                    ]
        scopes = [self.scope(m.source) for m in moves]
        for p in sorted(exits, key=self.chart.order.__getitem__, reverse=True):
            self.leave(p)
            self.active.remove(p)
            name = self.chart.names[p]
            self.inputs.pop(name, None)
            for parent in ancestors(p):
                owner = self.chart.names[parent]
                self.outputs.pop(owner, None)
                # Exiting a final state also invalidates queued completion
                # events for ancestors that remain active during a reset.
                if parent == p or self.chart.kind[p] == "final":
                    self.generations[owner] = self.generations.get(owner, 0) + 1
        targets = {}
        for move, scope in zip(moves, scopes):
            self.source = self.chart.names[move.source]
            self.context = self.effects.apply(
                move.result, replace(scope, context=self.context), self.source
            )
            for t in move.targets:
                targets[t] = resolve(move.result.get("input"), scope)
            self.source = None
        if targets:
            self.enter(targets)
        for name, predicate in checks:
            if not predicate(before, self.snapshot(), self.event):
                raise ValueError(f"Postcondition {name!r} failed")

    def leave(self, p):
        state = self.chart.nodes[p]
        self.source = self.chart.names[p]
        self.effects.cancel_timers(state, self.source)
        self.context = self.effects.apply(
            run_handler(state.get("exit"), self.scope(p), self.chart.machine),
            self.scope(p),
            self.source,
        )
        self.source = None
        self.effects.stop_children(self.chart.names[p], self.chart.invokes[p])

    def enter(self, targets):
        planned = self.active.copy()
        chart = self.chart
        pending = list(planned)

        def add(p, seen):
            if chart.kind[p] not in ("history", "fork"):
                for parent in ancestors(p):
                    if parent in planned:
                        break
                    planned.add(parent)
                    pending.append(parent)
                return
            if p in seen:
                raise ValueError("History target cycle")
            remembered = chart.kind[p] == "history" and self.history.get(chart.names[p])
            paths = (
                [chart.ids[name] for name in remembered]
                if remembered
                else chart.targets(p, chart.nodes[p]["target"])
            )
            for child in paths:
                add(child, seen | {p})

        for path in targets:
            add(path, set())
        while pending:
            p = pending.pop()
            if chart.kind[p] == "parallel":
                for child in chart.children[p]:
                    add(child, set())
            elif chart.kind[p] == "compound" and planned.isdisjoint(chart.children[p]):
                child, init = chart.defaults[p]
                targets[child] = init.get("input")
                add(child, set())
        for p in sorted(planned - self.active, key=chart.order.__getitem__):
            state, name = chart.nodes[p], chart.names[p]
            self.active.add(p)
            self.source = name
            if targets.get(p) is not None:
                self.inputs[name] = resolve(targets[p], self.scope(p))
            scope = self.scope(p)
            self.context = self.effects.apply(
                run_handler(state.get("entry"), scope, self.chart.machine), scope, name
            )
            self.effects.enter(state, name, chart.invokes[p], self.scope(p))
            if chart.kind[p] == "final":
                self.finish(p)
            self.source = None
        if self.done:
            for p in sorted(self.active, key=chart.order.__getitem__, reverse=True):
                self.leave(p)

    def finish(self, path):
        chart = self.chart
        output = resolve(chart.nodes[path].get("output"), self.scope(path))
        parent = path[:-1]
        if chart.kind[parent] == "parallel":
            self.outputs[chart.names[path]] = output
        while True:
            if chart.kind[parent] == "parallel":
                if not all(chart.names[r] in self.outputs for r in chart.children[parent]):
                    return
                output = {r[-1]: self.outputs[chart.names[r]] for r in chart.children[parent]}
            if not parent:
                self.done = True
                root = chart.nodes[()]
                self.output = (
                    resolve(root["output"], replace(self.scope(()), output=output))
                    if "output" in root and path
                    # Without an `output` of its own, a parallel machine has none:
                    # only a top-level final state passes its output on.
                    else None
                    if chart.kind[()] == "parallel"
                    else output
                )
                return
            self.effects.raised.append(
                {
                    "type": "xstate.done.state",
                    "stateId": chart.names[parent],
                    "generation": self.generations.get(chart.names[parent], 0),
                    "output": output,
                }
            )
            if chart.kind[parent[:-1]] != "parallel":
                return
            self.outputs[chart.names[parent]] = output
            parent = parent[:-1]
