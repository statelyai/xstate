namespace XState;

/// <summary>
/// Read-only snapshot data available to machine contracts (xstate v6 <c>ContractSnapshot</c>).
/// Experimental: the contract API may change in a minor release.
/// </summary>
/// <remarks>
/// Snapshots can share nested values with the machine's context, including mutable objects.
/// Treat the snapshot and every value reachable from it as read-only, and keep predicates free of
/// side effects.
/// </remarks>
public sealed class ContractSnapshot<TContext>
{
    private readonly Lazy<object> _value;

    internal ContractSnapshot(TContext context, Func<object> value, SnapshotStatus status)
    {
        Context = context;
        _value = new Lazy<object>(value, LazyThreadSafetyMode.None);
        Status = status;
    }

    /// <summary>The machine's context.</summary>
    public TContext Context { get; }

    /// <summary>The state value, in the same shape as <see cref="State{TContext}.Value"/>.</summary>
    public object Value => _value.Value;

    /// <summary>The snapshot status.</summary>
    public SnapshotStatus Status { get; }
}

/// <summary>
/// A named synchronous assertion on a machine's settled snapshots (an entry of xstate v6
/// <c>invariants</c>). Experimental: the contract API may change in a minor release.
/// </summary>
public sealed record MachineInvariant<TContext>(string Name, Func<ContractSnapshot<TContext>, bool> Predicate);

/// <summary>
/// A named synchronous assertion on the microstep that takes a transition (an entry of xstate v6
/// <c>ensures</c>). The predicate receives the snapshots before and after that microstep and the
/// event it processed. Experimental: the contract API may change in a minor release.
/// </summary>
public sealed record TransitionPostcondition<TContext>(
    string Name,
    Func<ContractSnapshot<TContext>, ContractSnapshot<TContext>, MachineEvent, bool> Predicate);

/// <summary>Which kind of machine contract a <see cref="ContractViolationError"/> reports.</summary>
public enum ContractKind
{
    /// <summary>A machine invariant (<see cref="MachineInvariant{TContext}"/>).</summary>
    Invariant,

    /// <summary>A transition postcondition (<see cref="TransitionPostcondition{TContext}"/>).</summary>
    Ensures
}
