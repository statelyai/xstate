using System.Collections.Immutable;
using System.Globalization;
using XState.Persistence;

namespace XState;

/// <summary>
/// Persist and restore — a port of xstate v6 <c>State.ts</c> <c>getPersistedSnapshot</c> and
/// <c>StateMachine.ts</c> <c>restoreSnapshot</c>, minus the runtime.
/// <para>
/// v6's versions operate on a live actor tree: persisting recurses into child <em>actors</em>, and
/// restoring re-creates them. This port has no runtime, so the two halves meet the host at the
/// seam instead — <see cref="PersistOptions.ChildSnapshot"/> supplies each child's persisted
/// state on the way out, and <see cref="RestoreResult{TContext}.Children"/> /
/// <see cref="RestoreResult{TContext}.Timers"/> describe what the host must re-create and re-arm
/// on the way back in.
/// </para>
/// </summary>
public sealed partial class StateMachine<TContext>
{
    // --- Persist ---

    /// <summary>
    /// Reduces <paramref name="state"/> to plain data. Throws rather than writing a snapshot that
    /// could never be restored: an inline <em>spawned</em> child (no registered source key) has
    /// nothing to name its logic, and a timer aimed at an actor the snapshot no longer knows has nothing to re-arm
    /// against.
    /// </summary>
    public PersistedSnapshot Persist(State<TContext> state, PersistOptions? options = null)
    {
        ArgumentNullException.ThrowIfNull(state);

        options ??= new PersistOptions();
        var rootAddress = options.RootAddress ?? ActorAddress.Root(Id);

        // An inline invoke persists without `src` and restores through its invoke definition
        // (v6 ceeebb056c), so only a child no active state invokes needs a source key.
        var invokedIds = state.Configuration
            .SelectMany(id => _idMap[id].Invokes)
            .Select(invoke => invoke.Id)
            .ToHashSet(StringComparer.Ordinal);

        var children = new List<PersistedChild>(state.Children.Length);
        foreach (var child in state.Children)
        {
            // v6 State.ts:606-613. The check is about the *source key*, not the logic: without one
            // there is no portable name for what to re-create.
            if (child.Src is null && !invokedIds.Contains(child.Id) && !options.AllowInlineActors)
            {
                throw new InvalidOperationException(
                    "An inline child actor cannot be persisted. Register the actor logic with " +
                    "Actor(\"key\", logic) on the machine builder and spawn it with SpawnAction(logic, Src: \"key\").");
            }

            var embed = options.EmbedChildren;

            // v6 State.ts:619-625: fail where it is actionable. A by-address reference without a
            // source key could be written but never restored.
            if (!embed && child.Src is null)
            {
                throw new InvalidOperationException(
                    $"Unable to persist child '{child.Id}' by address: it requires a registered source key.");
            }

            PersistedSnapshot? childSnapshot = null;
            if (embed)
            {
                childSnapshot = options.ChildSnapshot?.Invoke(child) ??
                    throw new InvalidOperationException(
                        $"Child '{child.Id}' has no persisted snapshot. Supply one through " +
                        $"{nameof(PersistOptions)}.{nameof(PersistOptions.ChildSnapshot)}, or set " +
                        $"{nameof(PersistOptions.EmbedChildren)} = false to persist the child by address.");
            }

            children.Add(new PersistedChild
            {
                Id = child.Id,
                Address = ActorAddress.Child(rootAddress, child.Id),
                Src = child.Src,
                SyncSnapshot = child.SyncSnapshot,
                RelayRejections = child.RelayRejections,
                Incarnation = child.Incarnation,
                Snapshot = childSnapshot,
                Remote = !embed
            });
        }

        var liveChildIds = state.Children.Select(c => c.Id).ToHashSet(StringComparer.Ordinal);

        var timers = new List<PersistedTimer>(state.Timers.Count);
        foreach (var timer in state.Timers)
        {
            // v6 State.ts:672-681: a send target that is no longer addressable would restore into
            // a timer with nowhere to fire.
            if (timer.Target is { } target &&
                target != EffectTarget.Parent &&
                target != EffectTarget.Self &&
                !liveChildIds.Contains(target))
            {
                throw new InvalidOperationException(
                    $"Unable to persist timer {timer.Key.Serialize()}: target actor '{target}' is no longer " +
                    "addressable from this snapshot.");
            }

            timers.Add(new PersistedTimer
            {
                Occurrence = timer.Occurrence,
                Id = timer.Id,
                Seq = timer.Seq,
                DelayMs = timer.Delay.TotalMilliseconds,
                Type = timer.Kind is TimerKind.Raise ? "@xstate.raise" : "@xstate.sendTo",
                // v6 State.ts:655-659: the session id on a pending actor-timeout belongs to the
                // incarnation that scheduled it and is re-stamped on restore, so it is stripped
                // here rather than persisted stale.
                Event = timer.Event is ActorTimeoutEvent { SessionId: not null } timeout
                    ? new ActorTimeoutEvent(timeout.ActorId)
                    : timer.Event,
                Target = timer.Target is EffectTarget.Self ? null : timer.Target,
                ScheduledAt = timer.ScheduledAt
            });
        }

        var history = new Dictionary<string, IReadOnlyList<string>>(StringComparer.Ordinal);
        foreach (var (id, slice) in state.HistoryValue)
        {
            history[id] = slice.IsDefault ? [] : [.. slice];
        }

        return new PersistedSnapshot
        {
            Status = PersistedStatus.Of(state.Status),
            Output = state.Output,
            Error = state.Error is { } error
                ? new PersistedError(error.GetType().FullName ?? error.GetType().Name, error.Message)
                : null,
            Value = state.Value,
            Context = state.Context,
            Children = children,
            Timers = timers,
            HistoryValue = history,
            NextActorIds = new Dictionary<string, int>(state.NextActorIds, StringComparer.Ordinal),
            NextTimerId = state.NextTimerId,
            NextTimerOccurrence = state.NextTimerOccurrence,
            NextIncarnation = state.NextIncarnation,
            // v6 State.ts:704-706 writes `stateInputs` only when the map has entries.
            StateInputs = state.StateInputs.IsEmpty
                ? null
                : new Dictionary<string, object?>(state.StateInputs, StringComparer.Ordinal),
            // v6 State.ts writes `machine` only when the machine declares a version.
            Machine = Version is null ? null : new PersistedMachineIdentity(Id, Version)
        };
    }

    // --- Restore ---

    /// <summary>
    /// Rebuilds a snapshot from persisted data and reports what the host must bring back with it.
    /// <para>
    /// Every failure throws, where v6's <c>createActor</c> swallows restore errors into an errored
    /// actor: this is a pure function with no error channel to route them to, and a caller that
    /// receives a <see cref="State{TContext}"/> back must be able to trust that it means what it
    /// says.
    /// </para>
    /// </summary>
    public RestoreResult<TContext> Restore(PersistedSnapshot snapshot, RestoreOptions<TContext>? options = null)
    {
        ArgumentNullException.ThrowIfNull(snapshot);

        options ??= new RestoreOptions<TContext>();

        snapshot = CheckIdentity(snapshot, options);

        var rootAddress = options.RootAddress ?? ActorAddress.Root(Id);

        // 0. Value — validated against this machine, then expanded to a full configuration. First,
        // because an inline invoke's child resolves through the active states' invoke definitions.
        if (snapshot.Value is null)
        {
            throw new InvalidSnapshotException("Persisted snapshot has an invalid state value.");
        }

        var configuration = ConfigurationOf(snapshot.Value);

        // 1. Children — resolved through the machine's registered sources.
        var children = new List<ChildToRestore>(snapshot.Children.Count);
        var childrenById = new Dictionary<string, ChildToRestore>(StringComparer.Ordinal);
        foreach (var persisted in snapshot.Children)
        {
            var address = string.IsNullOrEmpty(persisted.Address)
                ? ActorAddress.Child(rootAddress, persisted.Id)
                : persisted.Address;
            var incarnation = persisted.Incarnation ?? "0";

            ChildToRestore restored;
            if (persisted.Remote)
            {
                // v6 StateMachine.ts:1424-1431. A by-address child is re-attached, not re-created,
                // so the source key is the only thing a host can route by.
                if (persisted.Src is null || string.IsNullOrEmpty(persisted.Address))
                {
                    throw new InvalidSnapshotException(
                        $"Unable to restore remote child '{persisted.Id}': a child referenced by " +
                        "address requires a registered source key and an address.");
                }

                restored = new ChildToRestore(
                    persisted.Id, persisted.Src, address, incarnation, persisted.Snapshot, null, Remote: true,
                    persisted.SyncSnapshot, persisted.RelayRejections);
            }
            else
            {
                IActorLogic? logic;
                if (persisted.Src is null)
                {
                    logic = ResolveInvokedActorLogic(configuration, persisted.Id);
                }
                else if (!Sources.TryGetValue(persisted.Src, out logic))
                {
                    throw new InvalidSnapshotException(
                        $"Unable to restore child actor '{persisted.Id}': child source " +
                        $"'{persisted.Src}' is not provided in {StatePath.DescribeMachine(Id)}.");
                }

                restored = new ChildToRestore(
                    persisted.Id, persisted.Src, address, incarnation, persisted.Snapshot, logic, Remote: false,
                    persisted.SyncSnapshot, persisted.RelayRejections);
            }

            children.Add(restored);
            childrenById[persisted.Id] = restored;
        }

        // 2. Timers — re-armed by the host, so every target has to resolve now.
        var timers = new List<LogicalTimer>(snapshot.Timers.Count);
        foreach (var persisted in snapshot.Timers)
        {
            if (persisted.Type is not ("@xstate.raise" or "@xstate.sendTo"))
            {
                throw new InvalidSnapshotException($"Persisted timer has invalid type '{persisted.Type}'.");
            }

            if (persisted.Occurrence is < 0)
            {
                throw new InvalidSnapshotException($"Persisted timer has invalid occurrence {persisted.Occurrence}.");
            }

            string? target = persisted.Target;
            if (persisted.TargetActor is { } actorRef)
            {
                // A serialized actor-ref target resolves by address to a restored child; this
                // port has no actor system to route any other address through.
                target = children.FirstOrDefault(c => c.Address == actorRef.Actor)?.Id ??
                    throw new InvalidSnapshotException(
                        $"Unable to restore timer {TimerKey.For(persisted.Id, persisted.Seq, persisted.Event).Serialize()}: " +
                        $"target actor '{actorRef.Actor}' is unavailable.");
            }
            else if (target is not null && target != EffectTarget.Parent)
            {
                if (target == EffectTarget.Self)
                {
                    target = null;
                }
                else if (!childrenById.ContainsKey(target))
                {
                    throw new InvalidSnapshotException(
                        $"Unable to restore timer {TimerKey.For(persisted.Id, persisted.Seq, persisted.Event).Serialize()}: target actor '{target}' is unavailable.");
                }
            }

            // v6 StateMachine.ts:1494-1500: an actor-timeout event is re-stamped with the
            // restored child's incarnation, so firing it still matches that child.
            var evt = persisted.Event;
            if (evt is ActorTimeoutEvent timeout && childrenById.TryGetValue(timeout.ActorId, out var child))
            {
                evt = new ActorTimeoutEvent(timeout.ActorId, child.Incarnation);
            }

            timers.Add(new LogicalTimer(
                persisted.Id,
                persisted.Seq,
                TimeSpan.FromMilliseconds(persisted.DelayMs),
                persisted.Type == "@xstate.raise" ? TimerKind.Raise : TimerKind.SendTo,
                evt,
                target)
            {
                Occurrence = persisted.Occurrence,
                ScheduledAt = persisted.ScheduledAt
            });
        }

        // 3. History — v6 StateMachine.ts:1508-1544 warns and skips unresolvable ids rather than
        // failing: a history record is a hint about where to return to, not part of the current
        // configuration, and a machine that dropped the state has simply lost the hint.
        var history = ImmutableDictionary.CreateBuilder<string, ImmutableArray<string>>(StringComparer.Ordinal);
        foreach (var (key, ids) in snapshot.HistoryValue)
        {
            if (!_idMap.ContainsKey(key))
            {
                continue;
            }

            var resolved = ids.Where(_idMap.ContainsKey).ToImmutableArray();
            if (!resolved.IsEmpty)
            {
                history[key] = resolved;
            }
        }

        // 4. Counter folding (v6 StateMachine.ts:1590-1614). A legacy single `_nextActorId` has no
        // per-prefix meaning and is dropped on the way in (it is simply not part of this DTO);
        // generated-shaped child ids raise their prefix's counter to a floor, so a snapshot
        // written before per-prefix counters — or edited by hand — can never hand out a live
        // child's id a second time.
        var nextActorIds = new Dictionary<string, int>(snapshot.NextActorIds, StringComparer.Ordinal);
        foreach (var child in snapshot.Children)
        {
            if (TryParseGeneratedActorId(child.Id, out var prefix, out var index) &&
                (!nextActorIds.TryGetValue(prefix, out var counter) || counter <= index))
            {
                nextActorIds[prefix] = index + 1;
            }
        }

        // v6 persist/index.ts: the timer counter must be a non-negative integer, and restore
        // raises it above every persisted timer's seq so a new id-less timer never reuses one.
        if (snapshot.NextTimerId < 0)
        {
            throw new InvalidSnapshotException("Persisted snapshot has an invalid timer counter 'nextTimerId'.");
        }

        var nextTimerId = timers.Aggregate(snapshot.NextTimerId, (next, t) => t.Seq is { } seq ? Math.Max(next, seq + 1) : next);

        // The occurrence counter follows the same rule, so a restored replacement never reuses a
        // pending timer's occurrence and a stale firing of that timer cannot fire it.
        if (snapshot.NextTimerOccurrence < 0)
        {
            throw new InvalidSnapshotException("Persisted snapshot has an invalid timer counter 'nextTimerOccurrence'.");
        }

        var nextTimerOccurrence = timers.Aggregate(
            snapshot.NextTimerOccurrence,
            (next, t) => t.Occurrence is { } occurrence ? Math.Max(next, occurrence + 1) : next);

        var state = new State<TContext>
        {
            Configuration = configuration,
            Context = options.ContextConverter is { } convert
                ? convert(snapshot.Context)
                : (TContext)snapshot.Context!,
            Status = PersistedStatus.Parse(snapshot.Status),
            Output = snapshot.Output,
            Error = snapshot.Error is { } error ? new PersistedErrorException(error) : null,
            HistoryValue = history.ToImmutable(),
            Machine = this,
            NextActorIds = nextActorIds.ToImmutableDictionary(StringComparer.Ordinal),
            NextTimerId = nextTimerId,
            NextTimerOccurrence = nextTimerOccurrence,
            NextIncarnation = snapshot.NextIncarnation,
            Children = [.. children.Select(c =>
                new ChildRecord(c.Id, c.Src, c.Incarnation, c.SyncSnapshot, c.RelayRejections))],
            Timers = [.. timers],
            StateInputs = snapshot.StateInputs is null
                ? ImmutableDictionary.Create<string, object?>(StringComparer.Ordinal)
                : snapshot.StateInputs.ToImmutableDictionary(e => e.Key, e => e.Value, StringComparer.Ordinal)
        };

        // v6 persist/index.ts: a restored snapshot must satisfy the machine's invariants.
        AssertInvariants(state, null);

        return new RestoreResult<TContext>(state, children, timers);
    }

    /// <summary>
    /// The identity gate — v6 <c>StateMachine.ts</c>:1357-1402. Runs before anything is rebuilt: a
    /// snapshot from another machine, or another version of this one, must never be half-restored.
    /// </summary>
    private PersistedSnapshot CheckIdentity(PersistedSnapshot snapshot, RestoreOptions<TContext> options)
    {
        PersistedSnapshotIdentity.Validate(snapshot);
        var persistedVersion = snapshot.Machine?.Version;

        if (snapshot.Machine?.Id is { } persistedId && persistedId != Id)
        {
            throw new InvalidOperationException(
                $"Machine ID mismatch: persisted snapshot was created by machine '{persistedId}', " +
                $"but {StatePath.DescribeMachine(Id)} was provided.");
        }

        if (persistedVersion != Version)
        {
            if (options.Migrate is not { } migrate)
            {
                throw new InvalidOperationException(
                    $"Persisted snapshot version '{persistedVersion ?? "(none)"}' does not match machine " +
                    $"version '{Version ?? "(none)"}' for {StatePath.DescribeMachine(Id)}. Provide a " +
                    $"{nameof(RestoreOptions<TContext>)}.{nameof(RestoreOptions<TContext>.Migrate)} " +
                    "function to migrate old snapshots.");
            }

            snapshot = migrate(snapshot, persistedVersion);
        }

        return snapshot;
    }

    /// <summary>
    /// The full configuration a persisted <c>value</c> denotes — a port of v6 <c>getStateNodes</c>
    /// + <c>getAllStateNodes</c> (<c>stateUtils.ts</c>:150-200, 907-941): the nodes the value names,
    /// their ancestors, and the default descendants of any compound/parallel node the value left
    /// unresolved.
    /// </summary>
    internal IReadOnlyList<string> ConfigurationOf(object value)
    {
        var nodes = new HashSet<StateNode<TContext>> { Root };
        CollectValueNodes(value, Root, [], nodes);

        // A compound node with an active child in the set is already resolved; one without needs
        // its defaults (v6 guards this with `activeParentSet`).
        var activeParents = nodes.Where(n => n.Parent is not null).Select(n => n.Parent!).ToHashSet();
        foreach (var node in nodes.ToList())
        {
            if (node.Type is StateNodeType.Compound && !activeParents.Contains(node))
            {
                AddDefaultDescendants(node, nodes);
            }
            else if (node.Type is StateNodeType.Parallel)
            {
                foreach (var region in node.Children.Where(c => c.Type is not StateNodeType.History))
                {
                    if (nodes.Add(region))
                    {
                        AddDefaultDescendants(region, nodes);
                    }
                }
            }
        }

        foreach (var node in nodes.ToList())
        {
            for (var ancestor = node.Parent; ancestor is not null && nodes.Add(ancestor); ancestor = ancestor.Parent)
            {
            }
        }

        return [.. nodes.OrderBy(n => n.Order).Select(n => n.Id)];
    }

    /// <summary>
    /// The logic of the one active invoke definition with id <paramref name="childId"/> — v6
    /// <c>resolveInvokedActorLogic</c> (<c>utils.ts</c>), for a child persisted without a source key.
    /// </summary>
    private IActorLogic ResolveInvokedActorLogic(IReadOnlyList<string> configuration, string childId)
    {
        var definitions = configuration
            .SelectMany(id => _idMap[id].Invokes)
            .Where(invoke => invoke.Id == childId)
            .ToList();

        if (definitions.Count != 1)
        {
            throw new InvalidSnapshotException(
                $"Unable to restore child actor '{childId}': it has no source key, and " +
                $"{(definitions.Count > 0 ? "several active states" : "no active state")} of " +
                $"{StatePath.DescribeMachine(Id)} {(definitions.Count > 0 ? "invoke" : "invokes")} it.");
        }

        return definitions[0].Logic;
    }

    private void CollectValueNodes(
        object? value,
        StateNode<TContext> node,
        IReadOnlyList<string> path,
        HashSet<StateNode<TContext>> nodes)
    {
        if (StateValueShape.TryAsKey(value, out var key))
        {
            nodes.Add(ChildByKey(node, key) ?? throw MissingState(path, key));
            return;
        }

        var entries = StateValueShape.AsMap(value).ToList();
        var isMap = value is System.Collections.IDictionary or
            System.Text.Json.JsonElement { ValueKind: System.Text.Json.JsonValueKind.Object };
        if (!isMap || (entries.Count > 1 && node.Type is not StateNodeType.Parallel))
        {
            throw new InvalidSnapshotException(!isMap
                ? "Persisted snapshot has an invalid state value."
                : $"Persisted snapshot has multiple active children of non-parallel state " +
                  $"'{(path.Count == 0 ? "(machine)" : string.Join('.', path))}'.");
        }

        foreach (var (childKey, childValue) in entries)
        {
            var child = ChildByKey(node, childKey) ?? throw MissingState(path, childKey);
            nodes.Add(child);
            CollectValueNodes(childValue, child, [.. path, childKey], nodes);
        }
    }

    private InvalidSnapshotException MissingState(IReadOnlyList<string> path, string key) =>
        new($"Persisted snapshot references state '{string.Join('.', path.Append(key))}' which does " +
            $"not exist on {StatePath.DescribeMachine(Id)}.");

    private static StateNode<TContext>? ChildByKey(StateNode<TContext> node, string key) =>
        node.Children.FirstOrDefault(c => c.Key == key);

    /// <summary>
    /// The nodes entering <paramref name="node"/> by default would activate — v6
    /// <c>getInitialStateNodes</c>. Only reached for a value that leaves a branch unresolved; a
    /// value this machine produced always names its leaves.
    /// </summary>
    private static void AddDefaultDescendants(StateNode<TContext> node, HashSet<StateNode<TContext>> nodes)
    {
        switch (node.Type)
        {
            case StateNodeType.Parallel:
                // History pseudo-nodes are never part of a configuration.
                foreach (var region in node.Children.Where(c => c.Type is not StateNodeType.History))
                {
                    nodes.Add(region);
                    AddDefaultDescendants(region, nodes);
                }

                break;

            case StateNodeType.Compound:
                var targets = node.InitialTransition?.Targets is { Count: > 0 } explicitTargets
                    ? explicitTargets
                    : node.Children.FirstOrDefault(c => c.Type is not StateNodeType.History) is { } first
                        ? [first]
                        : Array.Empty<StateNode<TContext>>();

                foreach (var target in targets)
                {
                    for (var n = target; n is not null && n != node; n = n.Parent)
                    {
                        nodes.Add(n);
                    }

                    AddDefaultDescendants(target, nodes);
                }

                break;
        }
    }

    /// <summary>
    /// Splits a generated actor id (<c>{prefix}:{n}</c>) — the read half of the algorithm's
    /// <c>ReserveActorId</c>, applied to persisted ids on the way in.
    /// </summary>
    private static bool TryParseGeneratedActorId(string id, out string prefix, out int index)
    {
        prefix = string.Empty;
        index = 0;

        var separator = id.LastIndexOf(':');
        if (separator <= 0 || separator == id.Length - 1)
        {
            return false;
        }

        var digits = id.AsSpan(separator + 1);
        foreach (var c in digits)
        {
            if (c is < '0' or > '9')
            {
                return false;
            }
        }

        if (!int.TryParse(digits, NumberStyles.None, CultureInfo.InvariantCulture, out index) ||
            index == int.MaxValue)
        {
            return false;
        }

        prefix = id[..separator];
        return true;
    }

    PersistedSnapshot IMachineLogic.Persist(ISnapshot state, PersistOptions? options)
    {
        if (state is not State<TContext> typed)
        {
            throw new ArgumentException(
                $"Snapshot of type {state.GetType().Name} does not belong to {StatePath.DescribeMachine(Id)} " +
                $"(expected State<{typeof(TContext).Name}>).");
        }

        return Persist(typed, options);
    }

    IRestoreResult IMachineLogic.Restore(
        PersistedSnapshot snapshot,
        Func<PersistedSnapshot, string?, PersistedSnapshot>? migrate,
        Func<object?, object?>? contextConverter,
        string? rootAddress) =>
        Restore(snapshot, new RestoreOptions<TContext>
        {
            Migrate = migrate,
            ContextConverter = contextConverter is null ? null : value => (TContext)contextConverter(value)!,
            RootAddress = rootAddress
        });
}
