using System.Collections.Immutable;
using System.Globalization;

namespace XState;

/// <summary>
/// The pure interpretation core — a port of xstate v6 <c>stateUtils.ts</c>
/// (<c>microstep</c> / <c>macrostep</c>, SCXML §microstepProcedure).
/// </summary>
public sealed partial class StateMachine<TContext>
{
    // --- Mutable working state for one macrostep ---

    private sealed class Run
    {
        public HashSet<StateNode<TContext>> Nodes { get; } = [];
        public TContext Context { get; set; } = default!;

        public ImmutableDictionary<string, ImmutableArray<string>> History { get; set; } =
            ImmutableDictionary<string, ImmutableArray<string>>.Empty;

        public List<Effect> Effects { get; } = [];
        public List<MachineEvent> InternalQueue { get; } = [];
        public SnapshotStatus Status { get; set; } = SnapshotStatus.Active;
        public object? Output { get; set; }
        public Exception? Error { get; set; }

        /// <summary>
        /// Next generated actor index per id prefix (xstate v6 <c>_nextActorIds</c>); carried
        /// across macrosteps on the snapshot. Ordinal keys: an id prefix is an opaque string.
        /// </summary>
        public Dictionary<string, int> NextActorIds { get; } = new(StringComparer.Ordinal);

        /// <summary>
        /// Next timer sequence number for an id-less delayed send/raise (xstate v6
        /// <c>_nextTimerId</c>); carried across macrosteps on the snapshot.
        /// </summary>
        public int NextTimerId { get; set; }

        /// <summary>
        /// Next timer scheduling occurrence (xstate v6 <c>_nextTimerOccurrence</c>), stamped on
        /// every delayed raise/send; carried across macrosteps on the snapshot.
        /// </summary>
        public int NextTimerOccurrence { get; set; }

        /// <summary>
        /// Next child incarnation token (xstate v6 <c>matchesActorSession</c>): stamped on every
        /// spawn and echoed by the host on the child's done/error event.
        /// </summary>
        public int NextIncarnation { get; set; }

        /// <summary>Children believed to be running (invoked + spawned), in spawn order.</summary>
        public List<ChildRecord> Children { get; } = [];

        /// <summary>Logical timers believed to be outstanding, in schedule order.</summary>
        public List<LogicalTimer> Timers { get; } = [];

        /// <summary>
        /// Per-state input (xstate v6 <c>_stateInputs</c>), keyed by state id. Written when a
        /// transition carrying <c>input</c> is taken, once per target; never pruned, so a state's
        /// own exit actions can still read the input it was entered with.
        /// </summary>
        public Dictionary<string, object?> StateInputs { get; } = new(StringComparer.Ordinal);

        /// <summary>
        /// Ids of the children spawned during this macrostep, in spawn order. Their
        /// <see cref="StartEffect"/>s are appended once the macrostep settles (xstate v6
        /// <c>deriveDeferredStarts</c>), so a child never starts mid-macrostep.
        /// </summary>
        public List<string> DeferredStarts { get; } = [];

        /// <summary>
        /// SCXML <c>statesToInvoke</c>: states entered during this macrostep whose invocations are
        /// still to be started, with the event that entered them. Only used when
        /// <see cref="StateMachine{TContext}.DeferInvokes"/> is set.
        /// </summary>
        public List<(StateNode<TContext> Node, MachineEvent Event)> PendingInvokes { get; } = [];
    }

    // --- Public entry points ---

    public partial TransitionResult<TContext> GetInitialState(object? input)
    {
        var run = new Run { Context = ContextFactory(input) };
        var initEvent = new InitEvent(input);

        // Target the root and let AddDescendantStatesToEnter walk the initial-transition
        // chain: compounds entered by default get marked for default entry, while explicit
        // deep initial targets skip intermediate defaults (SCXML initial semantics).
        var initialTransition = new TransitionDefinition<TContext>
        {
            Source = Root,
            Targets = [Root],
            Reenter = true // the root itself is entered
        };

        Microstep(run, [initialTransition], initEvent, isInitial: true);
        Settle(run, initEvent);

        return CheckInvariants(Complete(run), initEvent);
    }

    public partial TransitionResult<TContext> Transition(State<TContext> state, MachineEvent evt)
    {
        // --- Boundary (xstate v6 `StateMachine.transition`) ---
        //
        // A rejected event is never delivered: the snapshot comes back untouched and the
        // rejection is reported as a dead letter, so a host can log/route it. Events in the
        // `xstate.`/`@xstate.` namespace are the host's own protocol (`xstate.timer`,
        // `xstate.done.actor`, …) and bypass the user validator.
        if (state.Status is not SnapshotStatus.Active)
        {
            return new TransitionResult<TContext>(state, [new DeadLetterEffect(evt, "stopped")]);
        }

        // An event type the machine declares as internal is its own to raise: one arriving from
        // outside is refused at the boundary (xstate v6 `internalEvents`, #5676). Raised events
        // never pass through here, so the same type stays deliverable from inside.
        if (InternalEvents.Contains(evt.Type))
        {
            return new TransitionResult<TContext>(state, [new DeadLetterEffect(evt, "internalEvent")]);
        }

        if (!IsInternalEventType(evt.Type) && EventValidator?.Invoke(evt) is { } rejection)
        {
            return new TransitionResult<TContext>(state, [new DeadLetterEffect(evt, "invalidEvent", rejection)]);
        }

        var run = NewRun(state);

        // xstate.stop: stop the children, cancel the timers, done. No state is exited, so no
        // exit action runs (stateUtils.ts `macrostep`, the XSTATE_STOP branch).
        if (evt is StopEvent)
        {
            EmitTeardown(run);
            run.Status = SnapshotStatus.Stopped;
            return Complete(run);
        }

        // A completion from an earlier incarnation of a still-live child id is not this child's
        // (stateUtils.ts `matchesActorSession`): drop it whole, snapshot unchanged.
        if (IsStaleActorEvent(run, evt))
        {
            return CheckInvariants(new TransitionResult<TContext>(state, []), evt);
        }

        if (evt is TimerEvent timer)
        {
            return FireTimer(run, state, timer);
        }

        // A child that reported done/error is no longer running — keep the ledger honest before
        // any transition can spawn a replacement under the same id.
        switch (evt)
        {
            case DoneActorEvent done:
                run.Children.RemoveAll(c => c.Id == done.ActorId);
                CancelActorTimeout(run, done.ActorId);
                break;
            case ErrorActorEvent errored:
                run.Children.RemoveAll(c => c.Id == errored.ActorId);
                CancelActorTimeout(run, errored.ActorId);
                break;
        }

        ApplyInvokeEventHooks(run, evt);

        var transitions = SelectTransitions(run, evt, out var rejections);

        // stateUtils.ts `macrostep` (`isErrorEvent`): an `xstate.error.*` event nobody handles
        // fails the actor rather than being silently swallowed. Every other unhandled event is
        // discarded. The failed snapshot is the *incoming* one with a terminal status — the
        // error path exits no states and releases nothing; only the termination effect is
        // emitted, and the host tears the actor down. A rejected error event is handled.
        if (transitions.Count == 0 && rejections.Count == 0 && !IgnoreUnhandledErrors && IsErrorEvent(evt))
        {
            var error = ErrorOf(evt);
            var errored = state with { Status = SnapshotStatus.Error, Error = error };

            return CheckInvariants(
                new TransitionResult<TContext>(
                    errored,
                    [new TerminateEffect(SnapshotStatus.Error, null, error)]),
                evt);
        }

        Microstep(run, transitions, evt, isInitial: false);
        EmitRejection(run, evt, rejections);
        Settle(run, evt);

        return CheckInvariants(Complete(run), evt);
    }

    /// <summary>
    /// Whether the machine would accept <paramref name="evt"/> in <paramref name="state"/>
    /// (xstate v6 <c>snapshot.check(event)</c>). Runs transition selection only: no action runs,
    /// no effect is produced, and <paramref name="state"/> is not changed. A snapshot that is not
    /// active returns <see cref="TransitionCheckStatus.Unhandled"/>.
    /// </summary>
    public TransitionCheck Check(State<TContext> state, MachineEvent evt)
    {
        ArgumentNullException.ThrowIfNull(state);
        ArgumentNullException.ThrowIfNull(evt);

        if (state.Status is not SnapshotStatus.Active)
        {
            return TransitionCheck.Unhandled;
        }

        // A rejecting transition has no targets, so its exit set is empty: conflict resolution
        // never removes it, and never removes every accepting transition (StateMachine.ts
        // `_checkTransition`).
        var accepted = SelectTransitions(NewRun(state), evt, out var rejections).Count > 0;

        return rejections.Count > 0
            ? new TransitionCheck(accepted ? TransitionCheckStatus.Partial : TransitionCheckStatus.Rejected, rejections)
            : accepted ? TransitionCheck.Accepted : TransitionCheck.Unhandled;
    }

    /// <summary>
    /// Reports the rejection groups of a refused event as the built-in <c>xstate.rejection</c>
    /// emitted event, after the event's own microstep (stateUtils.ts `createRejectionEffect`).
    /// </summary>
    private static void EmitRejection(Run run, MachineEvent evt, List<TransitionRejection> rejections)
    {
        if (rejections.Count > 0)
        {
            Emit(run, new EmitEffect(new RejectionEvent(evt, [.. rejections])));
        }
    }

    /// <summary>
    /// <c>xstate.timer</c> — the host reports that the timer with this key elapsed. A key that
    /// matches nothing on the ledger is a stale firing (the timer was cancelled, or its state exited)
    /// and changes nothing. So is a firing whose occurrence differs from the matching timer's: it
    /// belongs to a scheduling that a same-key replacement superseded. A firing without an
    /// occurrence matches by key alone. Otherwise the timer is struck off and its event delivered: a
    /// <see cref="TimerKind.Raise"/> onto the internal queue, a <see cref="TimerKind.SendTo"/> as
    /// an immediate send (stateUtils.ts `macrostep`, the XSTATE_TIMER branch).
    /// </summary>
    private TransitionResult<TContext> FireTimer(Run run, State<TContext> state, TimerEvent evt)
    {
        var timer = run.Timers.FirstOrDefault(t =>
            evt.Key.Matches(t) && (evt.Occurrence is null || t.Occurrence == evt.Occurrence));
        if (timer is null)
        {
            return CheckInvariants(new TransitionResult<TContext>(state, []), evt);
        }

        run.Timers.Remove(timer);

        MachineEvent? delayedEvent = null;
        if (timer.Kind is TimerKind.Raise)
        {
            delayedEvent = timer.Event;
            run.InternalQueue.Add(timer.Event);
        }
        else
        {
            Emit(run, new SendToEffect(timer.Target ?? EffectTarget.Self, timer.Event));
        }

        Settle(run, evt, delayedEvent);

        return CheckInvariants(Complete(run), evt);
    }

    /// <summary>
    /// Whether a done/error event names a live child but carries a different incarnation token —
    /// a report from an earlier child of the same id that the host relayed late. A null token
    /// means the host does not track incarnations and the event is accepted (xstate v6
    /// <c>matchesActorSession</c>).
    /// </summary>
    private static bool IsStaleActorEvent(Run run, MachineEvent evt)
    {
        var (actorId, sessionId) = evt switch
        {
            DoneActorEvent done => (done.ActorId, done.SessionId),
            ErrorActorEvent errored => (errored.ActorId, errored.SessionId),
            ActorTimeoutEvent timedOut => (timedOut.ActorId, timedOut.SessionId),
            SnapshotEvent snapshot => (snapshot.ActorId, snapshot.SessionId),
            RejectionActorEvent rejected => (rejected.ActorId, rejected.SessionId),
            _ => (null, null)
        };

        if (sessionId is null)
        {
            return false;
        }

        var child = run.Children.FirstOrDefault(c => c.Id == actorId);

        // A rejection is only relayed from a running child. Once that child is stopped, a report
        // still queued for it is stale even though the invoking state may remain active.
        return evt is RejectionActorEvent
            ? child is null || child.Incarnation != sessionId
            : child is not null && child.Incarnation != sessionId;
    }

    /// <summary>utils.ts <c>isErrorEvent</c>.</summary>
    private static bool IsErrorEvent(MachineEvent evt) =>
        evt.Type.StartsWith("xstate.error.", StringComparison.Ordinal);

    private static Exception ErrorOf(MachineEvent evt) => evt switch
    {
        ErrorActorEvent e => e.Error,
        ErrorPlatformEvent { Error: Exception e } => e,
        ErrorPlatformEvent e => new InvalidOperationException(
            e.Error?.ToString() ?? $"Unhandled error event '{e.Type}'."),
        _ => new InvalidOperationException($"Unhandled error event '{evt.Type}'.")
    };

    /// <summary>
    /// Whether a type belongs to the engine/host protocol rather than to the user's event set.
    /// Such events are delivered by the host itself and are never rejected by a user validator.
    /// </summary>
    private static bool IsInternalEventType(string type) =>
        type.StartsWith("xstate.", StringComparison.Ordinal) ||
        type.StartsWith("@xstate.", StringComparison.Ordinal);

    /// <summary>
    /// Closes a macrostep: the deferred <see cref="StartEffect"/>s for everything spawned during
    /// it, then a single <see cref="TerminateEffect"/> if it ended terminal (stateUtils.ts
    /// <c>completeMacrostep</c>).
    /// </summary>
    private TransitionResult<TContext> Complete(Run run)
    {
        foreach (var id in run.DeferredStarts)
        {
            run.Effects.Add(new StartEffect(id));
        }

        if (run.Status is SnapshotStatus.Done or SnapshotStatus.Error)
        {
            run.Effects.Add(new TerminateEffect(run.Status, run.Output, run.Error));
        }

        return ToResult(run);
    }

    private Run NewRun(State<TContext> state)
    {
        var run = new Run
        {
            Context = state.Context,
            History = state.HistoryValue,
            Status = state.Status,
            Output = state.Output,
            Error = state.Error,
            NextTimerId = state.NextTimerId,
            NextTimerOccurrence = state.NextTimerOccurrence,
            NextIncarnation = state.NextIncarnation
        };

        foreach (var (prefix, next) in state.NextActorIds)
        {
            run.NextActorIds[prefix] = next;
        }

        run.Children.AddRange(state.Children);

        foreach (var (stateId, input) in state.StateInputs)
        {
            run.StateInputs[stateId] = input;
        }

        run.Timers.AddRange(state.Timers);

        // Defensive restore floor. The counters travel on the same snapshot as `Children`, so a
        // snapshot this machine produced already reserves every generated-shaped child id — but a
        // hand-constructed or hand-edited snapshot may not, and a counter behind a live child
        // would hand that child's id out twice. O(children), once per macrostep.
        foreach (var child in state.Children)
        {
            ReserveActorId(run, child.Id);
        }

        foreach (var node in NodesOf(state.Configuration))
        {
            run.Nodes.Add(node);
        }

        return run;
    }

    private TransitionResult<TContext> ToResult(Run run) =>
        new(
            new State<TContext>
            {
                // Document order: the configuration must be deterministic, not hash-ordered.
                Configuration = [.. run.Nodes.OrderBy(n => n.Order).Select(n => n.Id)],
                Context = run.Context,
                Status = run.Status,
                Output = run.Output,
                Error = run.Error,
                HistoryValue = run.History,
                Machine = this,
                NextActorIds = run.NextActorIds.ToImmutableDictionary(StringComparer.Ordinal),
                NextTimerId = run.NextTimerId,
                NextTimerOccurrence = run.NextTimerOccurrence,
                NextIncarnation = run.NextIncarnation,
                Children = [.. run.Children],
                Timers = [.. run.Timers],
                StateInputs = run.StateInputs.ToImmutableDictionary(StringComparer.Ordinal)
            },
            [.. run.Effects]);

    // --- Macrostep loop (stateUtils.ts `macrostep`) ---

    /// <param name="delayedEvent">
    /// The event of a delayed raise this timer delivered. Its rejections are reported against it;
    /// rejections of ordinary raised events are not reported (stateUtils.ts `macrostep`).
    /// </param>
    private void Settle(Run run, MachineEvent evt, MachineEvent? delayedEvent = null)
    {
        var nextEvent = evt;
        // A timer notification must not run eventless transitions before its delayed event is
        // delivered (stateUtils.ts `macrostep`).
        var shouldSelectEventless = evt is not TimerEvent;
        var iterations = 0;
        // The last few state values visited, for the infinite-loop error (stateUtils.ts macrostep).
        var recentStates = new List<object>();
        List<TransitionRejection>? delayedRejections = null;

        while (run.Status is SnapshotStatus.Active)
        {
            if (++iterations > MaxMicrosteps)
            {
                throw new InfiniteTransitionError(Id, evt, MaxMicrosteps.Value, recentStates);
            }

            var enabled = shouldSelectEventless ? SelectEventlessTransitions(run, nextEvent) : [];
            var hadEventless = enabled.Count > 0;

            var before = Fingerprint(run);

            if (enabled.Count == 0)
            {
                if (run.InternalQueue.Count == 0)
                {
                    break;
                }

                nextEvent = run.InternalQueue[0];
                run.InternalQueue.RemoveAt(0);
                enabled = SelectTransitions(run, nextEvent, out var rejections);

                if (delayedEvent is not null && ReferenceEquals(nextEvent, delayedEvent))
                {
                    delayedEvent = null;
                    delayedRejections = rejections;
                }
            }

            Microstep(run, enabled, nextEvent, isInitial: false);

            if (delayedRejections is not null)
            {
                EmitRejection(run, nextEvent, delayedRejections);
                delayedRejections = null;
            }

            recentStates.Add(StateValueOf(run.Nodes.OrderBy(n => n.Order).Select(n => n.Id)));
            if (recentStates.Count > 5)
            {
                recentStates.RemoveAt(0);
            }

            // Eventless transitions are only re-selected if the microstep changed something.
            shouldSelectEventless = !hadEventless || Changed(before, run);
        }

        // SCXML mainEventLoop: the macrostep is stable, so start the invocations of every state
        // entered (and not since exited) during it. A machine that finished mid-macrostep has
        // already torn its children down, so it starts nothing.
        if (DeferInvokes && run.Status is SnapshotStatus.Active)
        {
            foreach (var (node, enteredWith) in run.PendingInvokes.OrderBy(p => p.Node.Order).ToList())
            {
                StartInvocations(run, node, enteredWith);
            }
        }

        run.PendingInvokes.Clear();
    }

    /// <summary>Emits the <see cref="SpawnEffect"/>s for one node's <c>invoke</c>s, in document order.</summary>
    private static void StartInvocations(Run run, StateNode<TContext> node, MachineEvent evt) =>
        ResolveInvocations(run, node, evt, ReserveInvocations(run, node));

    /// <summary>
    /// Emits one <see cref="SpawnEffect"/> per <c>invoke</c>, with its input still unresolved, so
    /// the children are addressable from the state's entry actions. Returns each spawn's position
    /// in <see cref="Run.Effects"/> for <see cref="ResolveInvocations"/>.
    /// </summary>
    private static List<(int Index, InvokeDefinition<TContext> Invoke)> ReserveInvocations(
        Run run,
        StateNode<TContext> node)
    {
        var reserved = new List<(int, InvokeDefinition<TContext>)>();

        foreach (var invoke in node.Invokes)
        {
            Emit(
                run,
                new SpawnEffect(
                    invoke.Id,
                    invoke.Logic,
                    null,
                    invoke.Src,
                    Incarnation: "",
                    SyncSnapshot: invoke.OnSnapshot.Count > 0,
                    RelayRejections: invoke.OnRejection.Count > 0));
            reserved.Add((run.Effects.Count - 1, invoke));
        }

        return reserved;
    }

    /// <summary>
    /// Resolves the input of each reserved spawn. Runs after the state's entry actions, so the
    /// input resolver sees the context they produced (xstate v6 #5907).
    /// </summary>
    private static void ResolveInvocations(
        Run run,
        StateNode<TContext> node,
        MachineEvent evt,
        List<(int Index, InvokeDefinition<TContext> Invoke)> reserved)
    {
        var aborted = new List<int>();

        foreach (var (index, invoke) in reserved)
        {
            var spawned = (SpawnEffect)run.Effects[index];

            // The invoke's input resolver reads the *state* input of the state it belongs to and
            // returns the *actor* input (stateUtils.ts `microstep`).
            var args = ArgsFor(run, evt, null, node.Id);
            try
            {
                run.Effects[index] = spawned with { Input = invoke.InputResolver?.Invoke(args) };
            }
            catch (SpawnAbortedException)
            {
                // The resolver refused the invocation: no child, no timeout (SCXML §6.4).
                aborted.Add(index);
                // An entry action may have stopped this child and spawned a replacement under the
                // same id; that replacement keeps its pending start.
                if (run.Children.RemoveAll(c => c.Id == spawned.Id && c.Incarnation == spawned.Incarnation) > 0)
                {
                    run.DeferredStarts.Remove(spawned.Id);
                }
                continue;
            }

            if (invoke.Timeout is null)
            {
                continue;
            }

            // The timeout event is stamped with the incarnation the spawn just minted, so a timer
            // left over from a previous child under this id is dropped when it fires
            // (stateUtils.ts:514-522, `matchesActorSession`).
            Emit(run, new RaiseEffect(
                new ActorTimeoutEvent(invoke.Id, spawned.Incarnation),
                null,
                invoke.Timeout.Resolve(args)));
        }

        for (var i = aborted.Count - 1; i >= 0; i--)
        {
            run.Effects.RemoveAt(aborted[i]);
        }
    }

    private static (HashSet<StateNode<TContext>> Nodes, TContext Context, object History) Fingerprint(Run run) =>
        ([.. run.Nodes], run.Context, run.History);

    private static bool Changed(
        (HashSet<StateNode<TContext>> Nodes, TContext Context, object History) before,
        Run run) =>
        !before.Nodes.SetEquals(run.Nodes) ||
        !ReferenceEquals(before.History, run.History) ||
        !EqualityComparer<TContext>.Default.Equals(before.Context, run.Context);

    // --- Microstep (SCXML https://www.w3.org/TR/scxml/#microstepProcedure) ---

    private void Microstep(
        Run run,
        List<TransitionDefinition<TContext>> transitions,
        MachineEvent evt,
        bool isInitial)
    {
        if (transitions.Count == 0)
        {
            return;
        }

        var filtered = RemoveConflictingTransitions(transitions, run);
        var before = filtered.Any(t => t.Ensures.Count > 0) ? ContractSnapshotOf(run) : null;

        // Entry resolves transition domains from the history before this microstep's exits, and
        // enters history targets from the history those exits record (stateUtils.ts
        // `computeEntrySet`).
        var domainHistory = run.History;

        if (!isInitial)
        {
            // Exit actions read the state input the state was *entered* with, so they run before
            // this transition's own input is recorded (stateUtils.ts:1573-1583).
            ExitStates(run, filtered, evt);

            // Keep only the inputs of states still active after exiting, so exited (and
            // re-entered) states never see a stale input (stateUtils.ts:1842-1854).
            foreach (var id in run.StateInputs.Keys.ToList())
            {
                if (!run.Nodes.Any(n => n.Id == id))
                {
                    run.StateInputs.Remove(id);
                }
            }
        }

        // Transition content runs between exit and entry, scoped to the source state's input.
        foreach (var transition in filtered)
        {
            RunActions(run, transition.Actions, evt, transition.Source.Id);
        }

        // xstate v6 stateUtils.ts:1855-1867: the input a transition carries is recorded under each
        // target the transition actually enters, before the entry pass — so the entering state's
        // own entry actions, invokes and output already see it.
        foreach (var transition in filtered)
        {
            ApplyTransitionInput(run, transition, evt);
        }

        EnterStates(run, filtered, evt, isInitial, domainHistory);

        if (before is not null)
        {
            AssertPostconditions(filtered, before, ContractSnapshotOf(run), evt);
        }
    }

    private void ExitStates(Run run, List<TransitionDefinition<TContext>> transitions, MachineEvent evt)
    {
        var statesToExit = ComputeExitSet(transitions, run);
        statesToExit.Sort((a, b) => b.Order.CompareTo(a.Order));

        // Record history *before* removing anything from the configuration.
        var currentNodes = run.Nodes.ToList();
        ImmutableDictionary<string, ImmutableArray<string>>.Builder? changedHistory = null;

        foreach (var exitNode in statesToExit)
        {
            foreach (var historyNode in exitNode.Children.Where(c => c.Type is StateNodeType.History && !c.IsFork && !c.IsJoin))
            {
                var recorded = historyNode.HistoryType is HistoryType.Deep
                    ? currentNodes.Where(n => IsAtomic(n) && IsDescendant(n, exitNode))
                    : currentNodes.Where(n => ReferenceEquals(n.Parent, exitNode));

                // A region that waited at the join being taken is recorded as the region itself:
                // its waiting state would take the join again when restored.
                StateNode<TContext> Remembered(StateNode<TContext> node) =>
                    node.WaitingFor is { } join &&
                    transitions.Any(t => ReferenceEquals(t.Join, join) && ReferenceEquals(t.Source, node.Parent!.Parent))
                        ? node.Parent!
                        : node;

                changedHistory ??= run.History.ToBuilder();
                changedHistory[historyNode.Id] = [.. recorded.OrderBy(n => n.Order).Select(n => Remembered(n).Id)];
            }
        }

        foreach (var exitNode in statesToExit)
        {
            ExitNode(run, exitNode, evt);
            run.Nodes.Remove(exitNode);
        }

        if (changedHistory is not null)
        {
            run.History = changedHistory.ToImmutable();
        }
    }

    /// <summary>
    /// The body of exiting one state node — cancel its delayed transitions, run its exit
    /// actions, stop its invoked children. Shared by <see cref="ExitStates"/> (which also
    /// removes the node from the configuration), the machine-done path and <see cref="Stop"/>.
    /// </summary>
    private void ExitNode(Run run, StateNode<TContext> node, MachineEvent evt)
    {
        CancelDelayedTransitions(run, node);

        if (node.Timeout is not null)
        {
            Emit(run, new CancelEffect(new TimerKey.ByEvent(new TimeoutEvent(node.Id))));
        }

        RunActions(run, node.Exit, evt, node.Id);

        // SCXML exitStates does `statesToInvoke.delete(s)`: a deferred invocation whose state is
        // left before the macrostep settles never starts, so there is nothing to stop either.
        if (run.PendingInvokes.RemoveAll(p => ReferenceEquals(p.Node, node)) > 0)
        {
            return;
        }

        foreach (var invoke in node.Invokes)
        {
            if (invoke.Timeout is not null)
            {
                Emit(run, new CancelEffect(new TimerKey.ByEvent(new ActorTimeoutEvent(invoke.Id))));
            }

            Emit(run, new StopChildEffect(invoke.Id));
        }
    }

    /// <summary>
    /// Cancels the timeout timer of an invoke that has just reported done or error, if one is
    /// outstanding.
    /// <para>
    /// Deviation from xstate v6: <c>StateNode.ts:586-611</c> synthesizes the cancelling transition
    /// for <c>xstate.done.actor</c> unconditionally but for <c>xstate.error.actor</c> only when
    /// the invoke declares <c>onError</c>, so an invoke with a timeout and no error handler leaves
    /// its timer running after the child fails. That asymmetry looks unintended; this port cancels
    /// on both.
    /// </para>
    /// </summary>
    private static void CancelActorTimeout(Run run, string actorId)
    {
        var key = new TimerKey.ByEvent(new ActorTimeoutEvent(actorId));
        if (run.Timers.Any(key.Matches))
        {
            Emit(run, new CancelEffect(key));
        }
    }

    /// <summary>
    /// Final teardown: cancel every timer still outstanding and stop every child still believed
    /// to be running (xstate v6 <c>cancelTimers</c> + <c>stopChildren</c>).
    /// </summary>
    private static void EmitTeardown(Run run)
    {
        foreach (var timer in run.Timers.ToList())
        {
            Emit(run, new CancelEffect(timer.Key));
        }

        foreach (var child in run.Children.ToList())
        {
            Emit(run, new StopChildEffect(child.Id));
        }
    }

    /// <summary>
    /// Records an effect and keeps the child/timer bookkeeping in sync. The recorded effect may
    /// differ from the one passed in (a spawn is stamped with its incarnation token; a delayed
    /// raise/send is stamped with the next timer occurrence and, when id-less and not built-in,
    /// the next timer sequence number).
    /// </summary>
    private static Effect Emit(Run run, Effect effect)
    {
        switch (effect)
        {
            case SpawnEffect spawn:
                // Every actor registration — invoked or spawned, generated id or explicit — passes
                // through here, so this is where the `{prefix}:{n}` reservation rule belongs.
                ReserveActorId(run, spawn.Id);

                // xstate v6 `assertChildIdFree` (transitionActions.ts) rejects two *live* actors
                // sharing an id: the second would shadow the first in the children map (and in the
                // address space), leaving the first unaddressable and unstoppable. An id whose
                // child this macrostep already stopped is free again — the supervisor/restart
                // pattern stops a child and respawns it under the same name in one transition.
                // `run.Children` is the ledger of live children and is updated eagerly by the
                // `StopChildEffect` case below and by the done/error handling in `Transition`, so
                // membership here *is* v6's "occupied and not stopped earlier in this transition".
                if (run.Children.Any(c => c.Id == spawn.Id))
                {
                    throw new InvalidOperationException(
                        $"Actor id '{spawn.Id}' is already in use by a running child. Give each " +
                        "invoke/spawn in a machine a unique id (ids must be unique across " +
                        "parallel regions too), or stop the existing child before reusing its id.");
                }

                // The incarnation token is minted here, from the snapshot's own counter, so that
                // it is reproduced exactly by a replay — the same rule the generated actor ids
                // follow. It is what tells a late done/error report of a *previous* child under
                // this id apart from one belonging to the child being created now.
                var incarnation = run.NextIncarnation++.ToString(CultureInfo.InvariantCulture);
                var stamped = spawn with { Incarnation = incarnation };
                effect = stamped;

                run.Children.Add(new ChildRecord(
                    stamped.Id, stamped.Src, incarnation, stamped.SyncSnapshot, stamped.RelayRejections));
                run.DeferredStarts.Add(stamped.Id);
                break;

            case StopChildEffect stop:
                run.Children.RemoveAll(c => c.Id == stop.ChildId);
                // A child spawned and stopped in the same macrostep must not be started at its end.
                run.DeferredStarts.RemoveAll(id => id == stop.ChildId);
                break;

            case RaiseEffect raise:
            {
                var seq = NextSeq(run, raise.Id, raise.Event);
                var occurrence = run.NextTimerOccurrence++;
                effect = raise with { Seq = seq ?? raise.Seq, Occurrence = occurrence };

                ScheduleTimer(
                    run,
                    new LogicalTimer(raise.Id, seq, raise.Delay, TimerKind.Raise, raise.Event, null)
                    {
                        Occurrence = occurrence
                    });
                break;
            }

            case SendToEffect { Delay: not null } send:
            {
                var seq = NextSeq(run, send.Id, send.Event);
                var occurrence = run.NextTimerOccurrence++;
                effect = send with { Seq = seq ?? send.Seq, Occurrence = occurrence };

                // The timer lives on the *sender*; `null` records "deliver to myself", matching
                // v6's `target === self ? 'self' : target` normalisation.
                var target = send.Target == EffectTarget.Self ? null : send.Target;
                ScheduleTimer(
                    run,
                    new LogicalTimer(send.Id, seq, send.Delay.Value, TimerKind.SendTo, send.Event, target)
                    {
                        Occurrence = occurrence
                    });
                break;
            }

            case CancelEffect cancel:
                run.Timers.RemoveAll(cancel.Key.Matches);
                break;
        }

        run.Effects.Add(effect);
        return effect;
    }

    /// <summary>
    /// The sequence number of an id-less delayed raise/send, so it can still be fired and
    /// cancelled by key. Built-in <c>after</c>/<c>timeout</c> timers get none: their event is
    /// their identity (xstate v6 <c>updateLogicalTimers</c>).
    /// </summary>
    private static int? NextSeq(Run run, string? id, MachineEvent evt) =>
        id is null && evt is not (AfterEvent or TimeoutEvent or ActorTimeoutEvent)
            ? run.NextTimerId++
            : null;

    /// <summary>
    /// Adds a timer to the ledger. Scheduling over an outstanding key replaces that timer in
    /// place, keeping its position, without a cancel: the host re-keys its schedule
    /// (xstate v6 <c>updateLogicalTimers</c>).
    /// </summary>
    private static void ScheduleTimer(Run run, LogicalTimer timer)
    {
        var index = run.Timers.FindIndex(timer.Key.Matches);
        if (index >= 0)
        {
            run.Timers[index] = timer;
        }
        else
        {
            run.Timers.Add(timer);
        }
    }

    /// <summary>
    /// The generated-id prefix of a spawned/invoked logic — a port of xstate v6
    /// <c>getActorIdPrefix</c> (<c>system.ts</c>): the logic's own id, unless it is empty (an
    /// anonymous machine), in which case the last-resort prefix <c>x</c> is used.
    /// <para>
    /// Deviation from v6: v6 prefers the <em>registered source key</em> when a spawn names its
    /// logic by string (<c>spawn('fetchUser')</c>). This port has no source-name registry — a
    /// spawn always carries the logic itself — so the logic id is the only available prefix.
    /// </para>
    /// <para>
    /// v6 additionally rejects a user source prefix starting with <c>xstate.</c>
    /// (<c>assertUnreservedPrefix</c>), because its runtime numbers internal helper actors
    /// (listeners, subscriptions) from system-level counters under that namespace and the two
    /// id spaces only stay disjoint by convention. This port ships no runtime and mints no
    /// internal actor ids, so there is nothing to collide with and the check is not enforced;
    /// a host that adds internal actors should re-introduce it.
    /// </para>
    /// </summary>
    private static string ActorIdPrefix(IActorLogic logic) =>
        logic is IMachineLogic { Id: { Length: > 0 } logicId }
            ? logicId
            : "x";

    /// <summary>
    /// Allocates the next generated child id (<c>{prefix}:{n}</c>) and advances that prefix's
    /// counter — xstate v6 <c>allocateChildId</c> (<c>transitionActions.ts</c>). The counters ride
    /// on the snapshot, so a replay from the same snapshot allocates the same ids. An index whose
    /// id is already held — by a live child, or as the id of an active state's invoke — is
    /// skipped (v6 <c>nextFreeChildIndex</c>).
    /// </summary>
    private static string AllocateActorId(Run run, IActorLogic logic)
    {
        var prefix = ActorIdPrefix(logic);
        var next = run.NextActorIds.TryGetValue(prefix, out var counter) ? counter : 0;
        while (IsActorIdHeld(run, $"{prefix}:{next}"))
        {
            next++;
        }

        run.NextActorIds[prefix] = next + 1;
        return $"{prefix}:{next}";
    }

    private static bool IsActorIdHeld(Run run, string id) =>
        run.Children.Any(c => c.Id == id) ||
        run.Nodes.Any(n => n.Invokes.Any(i => i.Id == id));

    /// <summary>
    /// xstate v6 <c>parseGeneratedActorId</c> + <c>reserveChildId</c> (<c>system.ts</c>,
    /// <c>transitionActions.ts</c>): an actor registered under an explicit generated-shaped id
    /// (<c>{prefix}:{n}</c>, split at the <em>last</em> <c>:</c>, non-empty prefix, non-negative
    /// integer suffix) reserves index <c>n</c>, so that prefix's counter jumps to
    /// <c>max(counter, n + 1)</c> and a child restored from a persisted snapshot can never be
    /// shadowed by a later generated spawn. Deliberately broader than the ids generation can
    /// produce: over-reserving only skips numbers, while under-reserving could collide.
    /// <para>
    /// Deviations from v6, both narrowing (they can only skip a reservation, never cause one):
    /// the suffix must be plain decimal digits (v6 runs it through JS <c>Number</c>, which also
    /// accepts <c>1e3</c>, whitespace and <c>0x</c> forms), and <c>n</c> must fit in an
    /// <see cref="int"/> (v6 tests <c>Number.isSafeInteger</c>).
    /// </para>
    /// </summary>
    private static void ReserveActorId(Run run, string id)
    {
        var separator = id.LastIndexOf(':');
        if (separator <= 0 || separator == id.Length - 1)
        {
            return;
        }

        var digits = id.AsSpan(separator + 1);
        foreach (var c in digits)
        {
            if (c is < '0' or > '9')
            {
                return;
            }
        }

        if (!int.TryParse(digits, out var reserved) || reserved == int.MaxValue)
        {
            return;
        }

        var prefix = id[..separator];
        if (!run.NextActorIds.TryGetValue(prefix, out var counter) || counter < reserved + 1)
        {
            run.NextActorIds[prefix] = reserved + 1;
        }
    }

    private void EnterStates(
        Run run,
        List<TransitionDefinition<TContext>> transitions,
        MachineEvent evt,
        bool isInitial,
        ImmutableDictionary<string, ImmutableArray<string>> domainHistory)
    {
        var statesToEnter = new HashSet<StateNode<TContext>>();
        var statesForDefaultEntry = new HashSet<StateNode<TContext>>();

        // `reenter` of the transition currently being expanded; see StillActive.
        var reenterCurrent = false;

        // History default transitions whose content is due, keyed by the history node's parent.
        var historyDefaults = new Dictionary<StateNode<TContext>, List<TransitionDefinition<TContext>>>();

        // A node still in the configuration was not exited by this transition, so a non-reenter
        // transition must not enter it again — the same rule the plain-target path applies to an
        // internal self-transition. Without it, targeting a history state whose recorded
        // configuration is still active re-runs entry actions, invocations and `after` timers
        // with no matching exit.
        bool StillActive(StateNode<TContext> node) => !reenterCurrent && run.Nodes.Contains(node);

        void AddAncestorStatesToEnter(IEnumerable<StateNode<TContext>> ancestors, StateNode<TContext>? reentrancyDomain)
        {
            foreach (var ancestor in ancestors)
            {
                if (reentrancyDomain is null || IsDescendant(ancestor, reentrancyDomain))
                {
                    statesToEnter.Add(ancestor);
                }

                if (ancestor.Type is StateNodeType.Parallel)
                {
                    foreach (var child in ProperChildren(ancestor))
                    {
                        if (!statesToEnter.Any(s => IsDescendant(s, child)))
                        {
                            statesToEnter.Add(child);
                            AddDescendantStatesToEnter(child);
                        }
                    }
                }
            }
        }

        void AddDescendantStatesToEnter(StateNode<TContext> node)
        {
            if (node.Type is StateNodeType.History)
            {
                if (run.History.TryGetValue(node.Id, out var recorded) && !recorded.IsDefaultOrEmpty)
                {
                    var historyNodes = NodesOf(recorded).Where(s => !StillActive(s)).ToList();
                    foreach (var s in historyNodes)
                    {
                        statesToEnter.Add(s);
                        AddDescendantStatesToEnter(s);
                    }
                    foreach (var s in historyNodes)
                    {
                        AddAncestorStatesToEnter(ProperAncestors(s, node.Parent), null);
                    }
                }
                else
                {
                    var defaultTransition = ResolveHistoryDefaultTransition(node);

                    // The history state's default transition is *content* the parent runs when the
                    // default is taken (xstate v6 `_historyDefaultTransition`, stateUtils.ts
                    // `computeEntrySet`): it is keyed by the history node's parent. The parent's
                    // own initial transition runs only when it is the default selected here.
                    if (node.Parent is { } historyParent)
                    {
                        if (ReferenceEquals(defaultTransition, historyParent.InitialTransition))
                        {
                            statesForDefaultEntry.Add(historyParent);
                        }
                        else if (defaultTransition.Actions.Count > 0)
                        {
                            if (!historyDefaults.TryGetValue(historyParent, out var list))
                            {
                                list = [];
                                historyDefaults[historyParent] = list;
                            }

                            list.Add(defaultTransition);
                        }
                    }

                    foreach (var s in defaultTransition.Targets)
                    {
                        // The history pseudo-node is never part of the configuration.
                        if (s.Type is not StateNodeType.History)
                        {
                            statesToEnter.Add(s);
                        }

                        AddDescendantStatesToEnter(s);
                    }
                    foreach (var s in defaultTransition.Targets)
                    {
                        AddAncestorStatesToEnter(ProperAncestors(s, node.Parent), null);
                    }
                }

                return;
            }

            if (node.Type is StateNodeType.Compound)
            {
                // An initial transition may name more than one target — a deep initial across the
                // regions of a descendant parallel state (stateUtils.ts:1771-1791).
                var initialStates = node.InitialTransition!.Targets;

                foreach (var initialState in initialStates)
                {
                    if (initialState.Type is not StateNodeType.History)
                    {
                        statesToEnter.Add(initialState);
                    }
                }

                // stateUtils.ts `addTargetsToEnter(..., defaultEntryNode)`: the compound state whose
                // initial transition is taken is the one marked for default entry, so its initial
                // actions and input run however it was reached (target, parallel sibling, or region
                // restarted by a cross-region transition).
                statesForDefaultEntry.Add(node);

                foreach (var initialState in initialStates)
                {
                    AddDescendantStatesToEnter(initialState);
                }

                foreach (var initialState in initialStates)
                {
                    AddAncestorStatesToEnter(ProperAncestors(initialState, node), null);
                }

                return;
            }

            if (node.Type is StateNodeType.Parallel)
            {
                foreach (var child in ProperChildren(node))
                {
                    if (!statesToEnter.Any(s => IsDescendant(s, child)))
                    {
                        statesToEnter.Add(child);
                        statesForDefaultEntry.Add(child);
                        AddDescendantStatesToEnter(child);
                    }
                }
            }
        }

        foreach (var transition in transitions)
        {
            if (transition.Targets.Count == 0)
            {
                // Targetless transition: content only, no state is exited or entered.
                continue;
            }

            var domain = GetTransitionDomain(transition, domainHistory);
            var reenter = transition.Reenter;
            reenterCurrent = reenter;

            foreach (var targetNode in transition.Targets)
            {
                // A descendant targeting the still-active root without `reenter` resets the root's
                // children but leaves the root itself active: only its initial transition runs
                // (stateUtils.ts `computeEntrySet`).
                if (targetNode.Type is not StateNodeType.History &&
                    ReferenceEquals(targetNode, domain) &&
                    targetNode.Parent is null &&
                    run.Nodes.Contains(targetNode))
                {
                    statesForDefaultEntry.Add(targetNode);
                }
                else if (targetNode.Type is not StateNodeType.History &&
                    (!ReferenceEquals(transition.Source, targetNode) ||
                     !ReferenceEquals(transition.Source, domain) ||
                     reenter))
                {
                    statesToEnter.Add(targetNode);
                    statesForDefaultEntry.Add(targetNode);
                }

                AddDescendantStatesToEnter(targetNode);
            }

            foreach (var s in GetEffectiveTargetStates(transition, run.History))
            {
                var ancestors = ProperAncestors(s, domain);
                if (domain?.Type is StateNodeType.Parallel)
                {
                    ancestors.Add(domain);
                }

                AddAncestorStatesToEnter(
                    ancestors,
                    transition.Source.Parent is null && reenter ? null : domain);
            }

            if (reenter && ReferenceEquals(domain, transition.Source))
            {
                statesToEnter.Add(transition.Source);
            }
        }

        if (isInitial)
        {
            statesForDefaultEntry.Add(Root);
        }

        // Default-entry content, in v6's order: the node's own initial transition first, then any
        // history default transition rooted at this node (stateUtils.ts `microstep`).
        void RunDefaultEntryContent(StateNode<TContext> node)
        {
            if (statesForDefaultEntry.Contains(node) && node.InitialTransition is { } initial)
            {
                ApplyTransitionInput(run, initial, evt, defaultEntry: true);
                RunActions(run, initial.Actions, evt, node.Id);
            }

            if (historyDefaults.TryGetValue(node, out var defaults))
            {
                foreach (var defaultTransition in defaults)
                {
                    ApplyTransitionInput(run, defaultTransition, evt, defaultEntry: true);
                    RunActions(run, defaultTransition.Actions, evt, node.Id);
                }
            }
        }

        var completedNodes = new HashSet<StateNode<TContext>>();

        // The root stays active when it only runs default-entry content (a root target without
        // `reenter`, or a history default rooted at it): it is visited for that content, with no
        // entry actions, invocations or timers (stateUtils.ts `microstep`, `defaultOnlyRoot`).
        var defaultOnlyRoot =
            (statesForDefaultEntry.Contains(Root) || historyDefaults.ContainsKey(Root)) &&
            !statesToEnter.Contains(Root);

        foreach (var node in statesToEnter.Concat(defaultOnlyRoot ? [Root] : []).OrderBy(n => n.Order))
        {
            if (!statesToEnter.Contains(node))
            {
                RunDefaultEntryContent(node);
                continue;
            }

            run.Nodes.Add(node);

            // Invoked actors are spawned *before* the entry actions run (xstate v6 order), so
            // an entry action can already address the child by id, and their input is resolved
            // *after*, so it sees the entry actions' context. A machine that defers invocations to
            // the end of the macrostep (SCXML order) only queues the node here.
            List<(int Index, InvokeDefinition<TContext> Invoke)>? reserved = null;
            if (DeferInvokes)
            {
                if (node.Invokes.Count > 0)
                {
                    run.PendingInvokes.Add((node, evt));
                }
            }
            else
            {
                reserved = ReserveInvocations(run, node);
            }

            RunActions(run, node.Entry, evt, node.Id);

            if (reserved is not null)
            {
                ResolveInvocations(run, node, evt, reserved);
            }
            RunDefaultEntryContent(node);

            // Delays resolve against the context the entry actions just produced (xstate v6 #5756);
            // cancel-on-exit order is unchanged.
            ScheduleDelayedTransitions(run, node, evt);

            if (node.Type is not StateNodeType.Final)
            {
                continue;
            }

            // --- Final state reached: raise done.state events, possibly finish the machine ---
            var parent = node.Parent;
            var ancestorMarker = parent?.Type is StateNodeType.Parallel ? parent : parent?.Parent;
            var rootCompletionNode = ancestorMarker ?? node;

            if (parent?.Type is StateNodeType.Compound)
            {
                run.InternalQueue.Add(new DoneStateEvent(parent.Id, ResolveOutput(node, run, evt)));
            }

            while (ancestorMarker?.Type is StateNodeType.Parallel &&
                   !completedNodes.Contains(ancestorMarker) &&
                   IsInFinalState(run.Nodes, ancestorMarker))
            {
                completedNodes.Add(ancestorMarker);

                run.InternalQueue.Add(new DoneStateEvent(ancestorMarker.Id, ParallelOutput(ancestorMarker, run, evt)));
                rootCompletionNode = ancestorMarker;
                ancestorMarker = ancestorMarker.Parent;
            }

            if (ancestorMarker is not null)
            {
                continue;
            }

            run.Status = SnapshotStatus.Done;
            run.Output = GetMachineOutput(rootCompletionNode, run, evt);

            // The machine is finished: nothing further may be entered, or the configuration
            // would grow states alongside the top-level final state that ended it.
            break;
        }

        if (run.Status is SnapshotStatus.Done)
        {
            // The machine is finished: run remaining exit actions (deepest first), then cancel
            // every outstanding delayed send and stop every child still running.
            foreach (var node in run.Nodes.OrderByDescending(n => n.Order).ToList())
            {
                ExitNode(run, node, evt);
            }

            EmitTeardown(run);
        }
    }

    /// <summary>
    /// Records the input a transition carries under each of its targets that it enters
    /// (xstate v6 <c>_stateInputs</c>, stateUtils.ts:1855-1867). A targetless transition records
    /// nothing; a target still active after the exit pass (not re-entered) keeps its old input.
    /// Initial and history default transitions (<paramref name="defaultEntry"/>) always record.
    /// </summary>
    private static void ApplyTransitionInput(
        Run run, TransitionDefinition<TContext> transition, MachineEvent evt, bool defaultEntry = false)
    {
        if (transition.InputResolver is null || transition.Targets.Count == 0)
        {
            return;
        }

        var input = transition.InputResolver(ArgsFor(run, evt, null, transition.Source.Id));

        foreach (var target in transition.Targets)
        {
            if (!defaultEntry && run.Nodes.Contains(target))
            {
                continue;
            }

            run.StateInputs[target.Id] = input;
        }
    }

    private object? ResolveOutput(StateNode<TContext> node, Run run, MachineEvent evt) =>
        node.Output?.Invoke(ArgsFor(run, evt, null, node.Id));

    /// <summary>
    /// The <c>done.state</c> payload of a completed parallel state: each region's key mapped to
    /// that region's own output. Read from the configuration rather than from the internal queue,
    /// because a region may have completed in an earlier microstep (or macrostep), by which time
    /// its <see cref="DoneStateEvent"/> has long been dequeued.
    /// </summary>
    private Dictionary<string, object?> ParallelOutput(StateNode<TContext> parallel, Run run, MachineEvent evt)
    {
        var regionOutput = new Dictionary<string, object?>();

        foreach (var region in ProperChildren(parallel))
        {
            regionOutput[region.Key] = RegionOutput(region, run, evt);
        }

        return regionOutput;
    }

    private object? RegionOutput(StateNode<TContext> region, Run run, MachineEvent evt)
    {
        if (region.Type is StateNodeType.Final)
        {
            return ResolveOutput(region, run, evt);
        }

        if (region.Type is StateNodeType.Parallel)
        {
            return ParallelOutput(region, run, evt);
        }

        var finalChild = ProperChildren(region)
            .FirstOrDefault(s => s.Type is StateNodeType.Final && run.Nodes.Contains(s));

        return finalChild is null ? null : ResolveOutput(finalChild, run, evt);
    }

    private object? GetMachineOutput(StateNode<TContext> rootCompletionNode, Run run, MachineEvent evt)
    {
        object? completionOutput = null;

        if (rootCompletionNode.Output is not null && rootCompletionNode.Parent is not null)
        {
            var rootDoneEvent = run.InternalQueue
                .OfType<DoneStateEvent>()
                .FirstOrDefault(e => e.StateId == Root.Id);

            completionOutput = rootDoneEvent is not null && ReferenceEquals(rootCompletionNode.Parent, Root)
                ? rootDoneEvent.Output
                : ResolveOutput(rootCompletionNode, run, evt);
        }
        else if (rootCompletionNode.Type is StateNodeType.Parallel)
        {
            completionOutput = run.InternalQueue
                .OfType<DoneStateEvent>()
                .FirstOrDefault(e => e.StateId == rootCompletionNode.Id)?.Output;
        }

        if (Root.Output is null)
        {
            return ReferenceEquals(rootCompletionNode.Parent, Root) ? completionOutput : null;
        }

        return Root.Output(new ActionArgs<TContext>(
            run.Context,
            new DoneStateEvent(rootCompletionNode.Id, completionOutput)));
    }

    // --- Actions -> context updates / raised events / effects ---

    /// <summary>Portable action type of the built-in <c>log</c> action.</summary>
    internal const string LogActionType = "@xstate.log";

    /// <summary>
    /// Action args scoped to one state: its own <see cref="ActionArgs{TContext}.Input"/> plus the
    /// whole <c>_stateInputs</c> ledger (xstate v6 passes only <c>input</c>; the map is this
    /// port's addition for hosts that want to inspect it).
    /// </summary>
    private static ActionArgs<TContext> ArgsFor(
        Run run,
        MachineEvent evt,
        Func<string, bool>? inPredicate,
        string? stateId) =>
        new(run.Context, evt, inPredicate)
        {
            Input = stateId is not null && run.StateInputs.TryGetValue(stateId, out var input) ? input : null,
            Inputs = run.StateInputs.Count == 0
                ? EmptyInputs
                : new System.Collections.ObjectModel.ReadOnlyDictionary<string, object?>(run.StateInputs)
        };

    private static readonly IReadOnlyDictionary<string, object?> EmptyInputs =
        new Dictionary<string, object?>(StringComparer.Ordinal);

    private void RunActions(
        Run run,
        IReadOnlyList<ActionDefinition<TContext>> actions,
        MachineEvent evt,
        string? inputStateId = null)
    {
        if (actions.Count == 0)
        {
            return;
        }

        // The In() predicate sees the configuration as it stands *now* (mid-transition), and is
        // captured by deferred effects, so it must be a snapshot rather than a live view.
        var inPredicate = MakeInPredicate(run);
        var scoped = ArgsFor(run, evt, inPredicate, inputStateId);

        foreach (var action in actions)
        {
            var args = scoped with { Context = run.Context, Params = action.Params };

            switch (action)
            {
                case AssignAction<TContext> assign:
                    run.Context = assign.Assigner(args);
                    break;

                case RaiseAction<TContext> raise:
                {
                    var raised = raise.EventFactory(args);
                    if (raise.Delay is null)
                    {
                        // An immediate raise never leaves the machine: it goes straight onto the
                        // internal queue and is consumed by this same macrostep.
                        run.InternalQueue.Add(raised);
                    }
                    else
                    {
                        Emit(run, new RaiseEffect(raised, raise.Id, raise.Delay.Resolve(args)));
                    }
                    break;
                }

                case SendToAction<TContext> send:
                    Emit(run, new SendToEffect(
                        send.TargetResolver(args),
                        send.EventFactory(args),
                        send.Id,
                        send.Delay?.Resolve(args)));
                    break;

                case CancelAction<TContext> cancel:
                    Emit(run, new CancelEffect(cancel.KeyResolver(args)));
                    break;

                case LogAction<TContext> log:
                {
                    // v6 resolves `log` to an ordinary action descriptor (`enq.log` pushes the
                    // system logger as a built-in action), so it travels as a *named* action
                    // whose params a host can read without running it.
                    var entry = new LogParams(log.MessageResolver(args), log.Label);
                    Emit(run, new ActionEffect(LogActionType, entry, () => { }));
                    break;
                }

                case CustomAction<TContext> custom:
                {
                    var bound = args;
                    Emit(run, new ActionEffect(custom.Name, custom.Params, () => custom.Execute(bound)));
                    break;
                }

                case EmitAction<TContext> emit:
                    Emit(run, new EmitEffect(emit.EventFactory(args)));
                    break;

                case SpawnAction<TContext> spawn:
                {
                    var (logic, src) = Builder.MachineResolver.ResolveActorSource(
                        this, spawn.Logic, spawn.Src, Id);

                    Emit(run, new SpawnEffect(
                        // xstate v6 `allocateChildId` (transitionActions.ts): `{prefix}:{n}` off
                        // the snapshot's per-prefix counters, prefix derived from the logic.
                        spawn.Id ?? AllocateActorId(run, logic),
                        logic,
                        spawn.InputResolver?.Invoke(args),
                        src,
                        Incarnation: ""));
                    break;
                }

                case StopChildAction<TContext> stop:
                    Emit(run, new StopChildEffect(stop.ChildIdResolver(args)));
                    break;

                case ScriptAction<TContext> script:
                    ApplyScriptResult(run, script.Run(args));
                    break;
            }
        }
    }

    /// <summary>Applies a <see cref="ScriptResult{TContext}"/>: context, raised events, effects, in order.</summary>
    private static void ApplyScriptResult(Run run, ScriptResult<TContext> result)
    {
        run.Context = result.Context;
        if (result.Raised is { } raised)
        {
            run.InternalQueue.AddRange(raised);
        }
        if (result.Effects is { } effects)
        {
            foreach (var effect in effects)
            {
                Emit(run, effect);
            }
        }
    }

    /// <summary>
    /// SCXML §3.13 main-event-loop steps that run for every active invocation on each external
    /// event, before transition selection: <c>&lt;finalize&gt;</c> (the invoke's
    /// <see cref="InvokeDefinition{TContext}.OnExternalEvent"/> hook) and <c>autoforward</c>.
    /// Only invocations whose child is live in the ledger take part; internal <c>xstate.*</c>
    /// events are never forwarded.
    /// </summary>
    private void ApplyInvokeEventHooks(Run run, MachineEvent evt)
    {
        foreach (var node in run.Nodes.OrderBy(n => n.Order).ToList())
        {
            foreach (var invoke in node.Invokes)
            {
                if (!run.Children.Any(c => c.Id == invoke.Id))
                {
                    continue;
                }

                if (invoke.OnExternalEvent is { } hook &&
                    hook(ArgsFor(run, evt, MakeInPredicate(run), node.Id)) is { } result)
                {
                    ApplyScriptResult(run, result);
                }

                if (invoke.AutoForward && !IsInternalEventType(evt.Type))
                {
                    Emit(run, new SendToEffect(invoke.Id, evt));
                }
            }
        }
    }

    private static void ScheduleDelayedTransitions(Run run, StateNode<TContext> node, MachineEvent evt)
    {
        var args = ArgsFor(run, evt, null, node.Id);

        for (var i = 0; i < node.After.Count; i++)
        {
            var (delay, _) = node.After[i];
            var afterEvent = new AfterEvent(node.AfterKeys[i], node.Id);
            var resolved = delay.Resolve(args);

            // v6 compiles `after` into an entry-time `enq.raise(event, { id, delay })` and an
            // exit-time `enq.cancel(id)`, so a delayed transition is a delayed *raise*: when it
            // fires the event lands on the internal queue of the state that scheduled it.
            Emit(run, new RaiseEffect(afterEvent, null, resolved));
        }

        // A state-level `timeout` is its own event category, so it can never collide with an
        // `after` entry on the same state (stateUtils.ts:466-470). The delay is resolved once,
        // after the state's entry actions (so it sees post-entry context); `onTimeout` sees the input as it stands when the timer fires.
        if (node.Timeout is not null)
        {
            Emit(run, new RaiseEffect(
                new TimeoutEvent(node.Id),
                null,
                node.Timeout.Resolve(args)));
        }
    }

    private static void CancelDelayedTransitions(Run run, StateNode<TContext> node)
    {
        for (var i = 0; i < node.After.Count; i++)
        {
            Emit(run, new CancelEffect(new TimerKey.ByEvent(new AfterEvent(node.AfterKeys[i], node.Id))));
        }
    }

    // --- Transition selection ---

    /// <summary>
    /// stateUtils.ts `selectEventTransitions`: each active leaf, in document order, searches
    /// itself and then its ancestors for an enabled transition. A node already searched by an
    /// earlier leaf is not searched again, so a shared ancestor's transition is selected once.
    /// A selected rejecting transition ends the search too, so it blocks parent fallback; it is
    /// returned as a rejection group in <paramref name="rejections"/>, not as a transition.
    /// </summary>
    private List<TransitionDefinition<TContext>> SelectTransitions(
        Run run,
        MachineEvent evt,
        out List<TransitionRejection> rejections)
    {
        var inPredicate = MakeInPredicate(run);
        var transitions = new List<TransitionDefinition<TContext>>();
        var checkedNodes = new HashSet<StateNode<TContext>>();
        rejections = [];

        foreach (var leaf in run.Nodes
                     .Where(n => !n.Children.Any(run.Nodes.Contains))
                     .OrderBy(n => n.Order))
        {
            for (var node = leaf; node is not null && checkedNodes.Add(node); node = node.Parent)
            {
                if (Next(node, run, evt, inPredicate) is { } selected)
                {
                    if (selected.Reject is null)
                    {
                        transitions.Add(selected);
                    }
                    else
                    {
                        rejections.Add(ResolveRejection(run, selected, evt, inPredicate));
                    }

                    break;
                }
            }
        }

        return transitions;
    }

    private static TransitionDefinition<TContext>? Next(
        StateNode<TContext> node,
        Run run,
        MachineEvent evt,
        Func<string, bool> inPredicate)
    {
        foreach (var candidate in Candidates(node, evt))
        {
            if (PassesGuard(candidate, run, evt, inPredicate))
            {
                return candidate;
            }
        }

        return null;
    }

    /// <summary>Resolves a selected rejecting transition's reasons against the current context.</summary>
    private static TransitionRejection ResolveRejection(
        Run run,
        TransitionDefinition<TContext> transition,
        MachineEvent evt,
        Func<string, bool> inPredicate) =>
        new(
            transition.Source.Id,
            Rejections.Validate(transition.Reject!(ArgsFor(run, evt, inPredicate, transition.Source.Id))));

    /// <summary>The join that an eventless transition leads to. Its source waits in place.</summary>
    private static StateNode<TContext>? AwaitedJoin(TransitionDefinition<TContext> transition) =>
        transition.Join is null && transition.Targets.Count > 0 ? transition.Targets[0].WaitingFor : null;

    /// <summary>
    /// The joins whose eventless incoming transitions can be taken now, because every region
    /// that leads to the join waits or has such a transition. At most one per parallel state, so
    /// that its regions never leave for different joins (stateUtils.ts `getReadyJoins`).
    /// </summary>
    private HashSet<StateNode<TContext>> ReadyJoins(
        Run run,
        MachineEvent evt,
        Func<string, bool> inPredicate,
        HashSet<StateNode<TContext>> blocked)
    {
        var arrivals = new Dictionary<StateNode<TContext>, HashSet<StateNode<TContext>>>();
        void Arrive(StateNode<TContext> join, StateNode<TContext> node)
        {
            foreach (var (region, waiting) in join.JoinRegions)
            {
                if (ReferenceEquals(node, waiting) || ReferenceEquals(node, region) || IsDescendant(node, region))
                {
                    if (!arrivals.TryGetValue(join, out var regions))
                    {
                        arrivals[join] = regions = [];
                    }

                    regions.Add(region);
                }
            }
        }

        foreach (var atomic in run.Nodes.Where(IsAtomic).OrderBy(n => n.Order))
        {
            if (atomic.WaitingFor is { } waitingFor)
            {
                Arrive(waitingFor, atomic);
                continue;
            }

            if (atomic.Type is StateNodeType.Choice)
            {
                continue;
            }

            var stop = false;
            for (StateNode<TContext>? node = atomic; node is not null && !stop; node = node.Parent)
            {
                foreach (var transition in node.Always)
                {
                    if (!PassesGuard(transition, run, evt, inPredicate))
                    {
                        continue;
                    }

                    if (AwaitedJoin(transition) is not { } join)
                    {
                        stop = true;
                        break;
                    }

                    Arrive(join, node);
                }
            }
        }

        var ready = new HashSet<StateNode<TContext>>();
        var owners = new HashSet<StateNode<TContext>>();
        foreach (var join in arrivals.Keys.OrderBy(join => join.Order))
        {
            var owner = join.JoinRegions[0].Region.Parent!;
            if (!blocked.Contains(join) && arrivals[join].Count == join.JoinRegions.Count && owners.Add(owner))
            {
                ready.Add(join);
            }
        }

        return ready;
    }

    /// <summary>The outermost parallel state around a state with a join whose regions all wait.</summary>
    private static StateNode<TContext>? CompletedJoinOwner(StateNode<TContext> node, Run run)
    {
        StateNode<TContext>? found = null;
        for (var ancestor = node.Parent; ancestor is not null; ancestor = ancestor.Parent)
        {
            if (ancestor.Always.Any(t => t.Join is { } join && join.JoinRegions.All(pair => run.Nodes.Contains(pair.Waiting))))
            {
                found = ancestor;
            }
        }

        return found;
    }

    /// <summary>stateUtils.ts `selectEventlessTransitions`.</summary>
    private List<TransitionDefinition<TContext>> SelectEventlessTransitions(Run run, MachineEvent evt)
    {
        if (!HasJoins)
        {
            return SelectEventlessTransitions(run, evt, null);
        }

        // A selected transition can remove an arrival that a join needs, by conflicting with it
        // or by leaving the waiting state. That join is then blocked for this microstep, so that
        // its other regions stay in place.
        var inPredicate = MakeInPredicate(run);
        var blocked = new HashSet<StateNode<TContext>>();
        while (true)
        {
            var ready = ReadyJoins(run, evt, inPredicate, blocked);
            var transitions = SelectEventlessTransitions(run, evt, ready);
            var incomplete = ready.OrderBy(join => join.Order).FirstOrDefault(join =>
            {
                var arrived = transitions
                    .Where(t => ReferenceEquals(AwaitedJoin(t), join))
                    .Select(t => Builder.JoinResolver.RegionOf(t.Source, join))
                    .ToHashSet();
                return arrived.Count > 0 && join.JoinRegions.Any(pair =>
                    run.Nodes.Contains(pair.Waiting)
                        ? transitions.Any(t => ComputeExitSet([t], run).Contains(pair.Waiting))
                        : !arrived.Contains(pair.Region));
            });
            if (incomplete is null)
            {
                return transitions;
            }

            blocked.Add(incomplete);
        }
    }

    private List<TransitionDefinition<TContext>> SelectEventlessTransitions(
        Run run,
        MachineEvent evt,
        HashSet<StateNode<TContext>>? readyJoins)
    {
        var inPredicate = MakeInPredicate(run);
        var enabled = new List<TransitionDefinition<TContext>>();

        foreach (var atomic in run.Nodes.Where(IsAtomic).OrderBy(n => n.Order))
        {
            // A choice state is exactly one eventless transition whose targets the choice
            // function picks (xstate v6 `formatChoiceTransitions`, StateNode.ts:382-411): the
            // machine enters it, resolves it and leaves it inside the same macrostep, so a choice
            // state is never observed in a settled snapshot.
            if (atomic.Type is StateNodeType.Choice)
            {
                enabled.Add(ResolveChoice(run, atomic, evt, inPredicate));
                continue;
            }

            // Once every region of a join waits, nothing inside the parallel state can come
            // before it, since the effects of the arrivals already ran.
            var start = (readyJoins is null ? null : CompletedJoinOwner(atomic, run)) ?? atomic;
            for (StateNode<TContext>? node = start; node is not null; node = node.Parent)
            {
                var found = false;
                foreach (var transition in node.Always)
                {
                    if (PassesGuard(transition, run, evt, inPredicate))
                    {
                        // Until the join can be taken, the source stays active and its other
                        // eventless transitions remain candidates.
                        if (readyJoins is not null &&
                            AwaitedJoin(transition) is { } awaited &&
                            (atomic.WaitingFor is not null || !readyJoins.Contains(awaited)))
                        {
                            continue;
                        }

                        // A rejecting eventless transition blocks fallback and is not reported.
                        if (transition.Reject is not null)
                        {
                            ResolveRejection(run, transition, evt, inPredicate);
                        }
                        else if (!enabled.Contains(transition))
                        {
                            enabled.Add(transition);
                        }
                        found = true;
                        break;
                    }
                }

                if (found)
                {
                    break;
                }
            }
        }

        return RemoveConflictingTransitions(enabled, run);
    }

    /// <summary>
    /// Runs a choice state's function and turns its <see cref="ChoiceResult"/> into an ordinary
    /// transition out of the choice node, so the rest of the algorithm (exit set, domain,
    /// ancestors, state input) applies unchanged.
    /// </summary>
    private TransitionDefinition<TContext> ResolveChoice(
        Run run,
        StateNode<TContext> node,
        MachineEvent evt,
        Func<string, bool> inPredicate)
    {
        var result = node.Choice!(ArgsFor(run, evt, inPredicate, node.Id))
                     ?? throw new InvalidOperationException(
                         $"Choice state \"{node.Id}\" must resolve to a target.");

        if (result.Targets.Count == 0)
        {
            throw new InvalidOperationException(
                $"Choice state \"{node.Id}\" must resolve to a target.");
        }

        return new TransitionDefinition<TContext>
        {
            Source = node,
            Event = null,
            TargetIds = [.. result.Targets],
            Targets = [.. result.Targets.Select(t => Builder.MachineResolver.ResolveTarget(this, node, t) is { IsJoin: true } join
                ? throw Builder.JoinResolver.Invalid(join, $"the choice '#{node.Id}' returned it. Return a state that leads to the join instead.")
                : Builder.MachineResolver.ResolveTarget(this, node, t))],
            Reenter = result.Reenter,
            InputResolver = result.Input is null ? null : _ => result.Input
        };
    }

    private static bool PassesGuard(
        TransitionDefinition<TContext> transition,
        Run run,
        MachineEvent evt,
        Func<string, bool> inPredicate) =>
        // The transition of a join applies once every region that leads to the join waits.
        (transition.Join is null || transition.Join.JoinRegions.All(pair => run.Nodes.Contains(pair.Waiting))) &&
        (transition.Matches is null || transition.Matches(evt)) &&
        (transition.Guard is null ||
         transition.Guard(new GuardArgs<TContext>(run.Context, evt, inPredicate)));

    private Func<string, bool> MakeInPredicate(Run run)
    {
        var configuration = run.Nodes.Select(n => n.Id).ToHashSet();
        return stateId =>
            (!stateId.StartsWith('#') && configuration.Contains(stateId)) ||
            (ResolveStateId(stateId) is { } resolved && configuration.Contains(resolved));
    }

    /// <summary>
    /// Candidate transitions for an event — a port of xstate v6 <c>getCandidates</c>
    /// (<c>stateUtils.ts</c>): every descriptor that names the event type exactly comes first in document order, then the descriptors that only matched by
    /// wildcard, <em>longest descriptor string first</em>.
    /// </summary>
    private static IEnumerable<TransitionDefinition<TContext>> Candidates(
        StateNode<TContext> node,
        MachineEvent evt)
    {
        var matching = node.Transitions
            .Where(t => t.Event is not null && t.Event.Matches(evt))
            .ToList();

        if (matching.Count == 0)
        {
            return [];
        }

        var exact = matching.Where(t => IsExactDescriptor(t.Event!, evt)).OrderBy(t => t.Order);
        var wildcard = matching
            .Where(t => !IsExactDescriptor(t.Event!, evt))
            .OrderByDescending(t => DescriptorLength(t.Event!))
            .ThenBy(t => t.Order);

        return exact.Concat(wildcard);
    }

    /// <summary>
    /// Whether a descriptor names this event outright rather than catching it by wildcard.
    /// Non-string descriptors (CLR type, synthesized predicate) are always exact: they are
    /// generated for one event shape and never act as catch-alls.
    /// </summary>
    private static bool IsExactDescriptor(
        EventDescriptor descriptor,
        MachineEvent evt) =>
        descriptor is not EventDescriptor.ByPattern pattern ||
        pattern.Pattern == evt.Type;

    private static int DescriptorLength(EventDescriptor descriptor) =>
        descriptor is EventDescriptor.ByPattern pattern ? pattern.Pattern.Length : int.MaxValue;

    // --- Conflict resolution / transition domain (SCXML) ---

    private List<TransitionDefinition<TContext>> RemoveConflictingTransitions(
        List<TransitionDefinition<TContext>> enabled,
        Run run)
    {
        var filtered = new List<TransitionDefinition<TContext>>();
        var exitSets = new Dictionary<TransitionDefinition<TContext>, List<StateNode<TContext>>>();

        List<StateNode<TContext>> ExitSetOf(TransitionDefinition<TContext> t)
        {
            if (!exitSets.TryGetValue(t, out var exitSet))
            {
                exitSet = ComputeExitSet([t], run);
                if (exitSet.Count == 0 && t.Targets.Count > 0 &&
                    GetTransitionDomain(t, run.History) is { } domain &&
                    !ReferenceEquals(domain, t.Source))
                {
                    // A transition whose domain narrows from an ancestor to an active leaf (a
                    // parallel state targeting one of its atomic regions) exits nothing, but
                    // would enter that leaf if another transition exited it. It conflicts on
                    // the leaf (xstate v6 `removeConflictingTransitions`).
                    exitSet.Add(domain);
                }

                exitSets[t] = exitSet;
            }
            return exitSet;
        }

        foreach (var t1 in enabled)
        {
            var preempted = false;
            var toRemove = new List<TransitionDefinition<TContext>>();

            foreach (var t2 in filtered)
            {
                if (!ExitSetOf(t1).Intersect(ExitSetOf(t2)).Any())
                {
                    continue;
                }

                if (IsDescendant(t1.Source, t2.Source))
                {
                    toRemove.Add(t2);
                }
                else if (t2.Source.Type is StateNodeType.Final && t1.Source.Type is not StateNodeType.Final)
                {
                    // A transition from a done region yields to one from a live state.
                    toRemove.Add(t2);
                }
                else
                {
                    preempted = true;
                    break;
                }
            }

            if (!preempted)
            {
                foreach (var t3 in toRemove)
                {
                    filtered.Remove(t3);
                }
                filtered.Add(t1);
            }
        }

        return filtered;
    }

    private List<StateNode<TContext>> ComputeExitSet(
        IReadOnlyList<TransitionDefinition<TContext>> transitions,
        Run run)
    {
        var statesToExit = new HashSet<StateNode<TContext>>();

        foreach (var transition in transitions)
        {
            if (transition.Targets.Count == 0)
            {
                continue;
            }

            var domain = GetTransitionDomain(transition, run.History);
            var reenter = transition.Reenter;

            if (reenter && ReferenceEquals(transition.Source, domain))
            {
                statesToExit.Add(domain!);
            }

            foreach (var node in run.Nodes)
            {
                if (IsDescendant(node, domain))
                {
                    statesToExit.Add(node);
                }
            }
        }

        return [.. statesToExit];
    }

    private StateNode<TContext>? GetTransitionDomain(
        TransitionDefinition<TContext> transition,
        ImmutableDictionary<string, ImmutableArray<string>> history)
    {
        var targetStates = GetEffectiveTargetStates(transition, history);
        var reenter = transition.Reenter;

        // An explicit domain (xstate v6 `_transitionDomain`, set by the SCXML compiler from
        // `transition/@type`) replaces the whole heuristic below with literal SCXML
        // `getTransitionDomain`: no `reenter`, no parallel narrowing, and the LCCA must be a
        // *compound* ancestor (stateUtils.ts:1250-1270).
        if (transition.Domain is { } domainKind)
        {
            if (domainKind is TransitionDomain.Internal &&
                transition.Source.Type is StateNodeType.Compound &&
                targetStates.All(t => IsDescendant(t, transition.Source)))
            {
                return transition.Source;
            }

            var candidates = new List<StateNode<TContext>>(targetStates) { transition.Source };
            var first = candidates[0];
            var rest = candidates.Skip(1).ToList();

            foreach (var ancestor in ProperAncestors(first, null))
            {
                if (ancestor.Type is StateNodeType.Compound &&
                    rest.All(sn => IsDescendant(sn, ancestor)))
                {
                    return ancestor;
                }
            }

            return null;
        }

        if (targetStates.All(t => ReferenceEquals(t, transition.Source) || IsDescendant(t, transition.Source)))
        {
            return reenter ? transition.Source : NarrowParallelDomain(transition.Source, targetStates);
        }

        var all = new List<StateNode<TContext>>(targetStates) { transition.Source };
        var head = all[0];
        var tail = all.Skip(1).ToList();

        foreach (var ancestor in ProperAncestors(head, null))
        {
            if (tail.All(sn => IsDescendant(sn, ancestor)))
            {
                // SCXML includes the parallel state in the exit set when a transition crosses its
                // regions, so the domain is its nearest compound ancestor (stateUtils.ts
                // `getTransitionDomain`).
                if (ancestor.Type is StateNodeType.Parallel &&
                    ReferenceEquals(NarrowParallelDomain(ancestor, all), ancestor))
                {
                    return ProperAncestors(ancestor, null)
                        .FirstOrDefault(parent => parent.Type is StateNodeType.Compound);
                }

                return reenter ? ancestor : NarrowParallelDomain(ancestor, targetStates);
            }
        }

        return reenter ? null : NarrowParallelDomain(Root, targetStates);
    }

    private static StateNode<TContext> NarrowParallelDomain(
        StateNode<TContext> domain,
        List<StateNode<TContext>> targetStates)
    {
        var narrowed = domain;
        while (narrowed.Type is StateNodeType.Parallel)
        {
            var region = ProperChildren(narrowed).FirstOrDefault(child =>
                targetStates.All(target => ReferenceEquals(target, child) || IsDescendant(target, child)));

            if (region is null)
            {
                break;
            }

            narrowed = region;
        }

        return narrowed;
    }

    private List<StateNode<TContext>> GetEffectiveTargetStates(
        TransitionDefinition<TContext> transition,
        ImmutableDictionary<string, ImmutableArray<string>> history)
    {
        var result = new List<StateNode<TContext>>();

        foreach (var target in transition.Targets)
        {
            if (target.Type is not StateNodeType.History)
            {
                if (!result.Contains(target))
                {
                    result.Add(target);
                }
                continue;
            }

            if (history.TryGetValue(target.Id, out var recorded) && !recorded.IsDefaultOrEmpty)
            {
                foreach (var node in NodesOf(recorded))
                {
                    if (!result.Contains(node))
                    {
                        result.Add(node);
                    }
                }
            }
            else
            {
                foreach (var node in GetEffectiveTargetStates(ResolveHistoryDefaultTransition(target), history))
                {
                    if (!result.Contains(node))
                    {
                        result.Add(node);
                    }
                }
            }
        }

        return result;
    }

    private static TransitionDefinition<TContext> ResolveHistoryDefaultTransition(StateNode<TContext> historyNode)
    {
        var resolved = ResolveHistoryDefaultTransitionCore(historyNode);

        // A default that resolves back to the history node itself (e.g. the parent's initial
        // state *is* the history node) would recurse forever while computing the entry set.
        if (resolved.Targets.Count == 0 || resolved.Targets.Any(t => ReferenceEquals(t, historyNode)))
        {
            throw new InvalidOperationException(
                $"History state '#{historyNode.Id}' has no recorded history and no usable default target: " +
                $"its default target resolves back to itself (state '#{historyNode.Parent?.Id}' uses " +
                $"'{historyNode.Key}' as its initial state). Give the history state an explicit default " +
                "target, or point the parent's initial state at a non-history child.");
        }

        return resolved;
    }

    private static TransitionDefinition<TContext> ResolveHistoryDefaultTransitionCore(StateNode<TContext> historyNode)
    {
        if (historyNode.HistoryDefault is { } explicitDefault)
        {
            return explicitDefault;
        }

        var parent = historyNode.Parent!;

        if (parent.Type is StateNodeType.Parallel)
        {
            return new TransitionDefinition<TContext>
            {
                Source = historyNode,
                Targets = [parent],
                Reenter = false
            };
        }

        return parent.InitialTransition
               ?? throw new InvalidOperationException(
                   $"History state '#{historyNode.Id}' has no default target and its parent has no initial state.");
    }

    // --- Tree helpers ---

    private static IEnumerable<StateNode<TContext>> ProperChildren(StateNode<TContext> node) =>
        node.Children.Where(c => c.Type is not StateNodeType.History);

    private static bool IsAtomic(StateNode<TContext> node) =>
        node.Type is StateNodeType.Atomic or StateNodeType.Final or StateNodeType.Choice;

    private static bool IsDescendant(StateNode<TContext> child, StateNode<TContext>? parent)
    {
        var marker = child;
        while (marker.Parent is not null && !ReferenceEquals(marker.Parent, parent))
        {
            marker = marker.Parent;
        }

        return ReferenceEquals(marker.Parent, parent);
    }

    private static List<StateNode<TContext>> ProperAncestors(StateNode<TContext> node, StateNode<TContext>? to)
    {
        var ancestors = new List<StateNode<TContext>>();
        if (ReferenceEquals(to, node))
        {
            return ancestors;
        }

        var marker = node.Parent;
        while (marker is not null && !ReferenceEquals(marker, to))
        {
            ancestors.Add(marker);
            marker = marker.Parent;
        }

        return ancestors;
    }

    private static bool IsInFinalState(HashSet<StateNode<TContext>> nodes, StateNode<TContext> node) => node.Type switch
    {
        StateNodeType.Compound => ProperChildren(node).Any(s => s.Type is StateNodeType.Final && nodes.Contains(s)),
        StateNodeType.Parallel => ProperChildren(node).All(s => IsInFinalState(nodes, s)),
        _ => node.Type is StateNodeType.Final
    };
}
