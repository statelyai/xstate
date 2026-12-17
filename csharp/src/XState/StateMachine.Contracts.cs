namespace XState;

/// <summary>Machine contracts: invariants and transition postconditions (xstate v6 <c>contracts.ts</c>).</summary>
public sealed partial class StateMachine<TContext>
{
    /// <summary>
    /// Named assertions checked on every settled snapshot, in declaration order (xstate v6
    /// <c>invariants</c>). Declared with
    /// <see cref="Builder.MachineBuilder{TContext}.Invariant(string, Func{ContractSnapshot{TContext}, bool})"/>.
    /// Experimental: the contract API may change in a minor release.
    /// </summary>
    public IReadOnlyList<MachineInvariant<TContext>> Invariants { get; internal set; } = [];

    /// <summary>Checks the invariants on a macrostep's result and returns it unchanged.</summary>
    private TransitionResult<TContext> CheckInvariants(TransitionResult<TContext> result, MachineEvent evt)
    {
        AssertInvariants(result.State, evt.Type);
        return result;
    }

    /// <summary>
    /// <c>assertMachineInvariants</c>: checks a settled snapshot. <paramref name="eventType"/> is
    /// null for a restored snapshot.
    /// </summary>
    private void AssertInvariants(State<TContext> state, string? eventType)
    {
        if (Invariants.Count == 0)
        {
            return;
        }

        var snapshot = new ContractSnapshot<TContext>(state.Context, () => state.Value, state.Status);
        foreach (var invariant in Invariants)
        {
            AssertContract(ContractKind.Invariant, invariant.Name, () => invariant.Predicate(snapshot), eventType, null);
        }
    }

    /// <summary>The working state of a macrostep, as a contract snapshot.</summary>
    private ContractSnapshot<TContext> ContractSnapshotOf(Run run)
    {
        var configuration = run.Nodes.Select(n => n.Id).ToList();
        return new ContractSnapshot<TContext>(run.Context, () => StateValueOf(configuration), run.Status);
    }

    /// <summary>
    /// <c>assertTransitionEnsures</c>: checks the postconditions of every transition taken by one
    /// microstep against that microstep's before and after snapshots.
    /// </summary>
    private void AssertPostconditions(
        List<TransitionDefinition<TContext>> transitions,
        ContractSnapshot<TContext> before,
        ContractSnapshot<TContext> after,
        MachineEvent evt)
    {
        foreach (var transition in transitions)
        {
            foreach (var ensures in transition.Ensures)
            {
                AssertContract(
                    ContractKind.Ensures,
                    ensures.Name,
                    () => ensures.Predicate(before, after, evt),
                    evt.Type,
                    transition.Source.Id);
            }
        }
    }

    private void AssertContract(
        ContractKind kind,
        string name,
        Func<bool> assertion,
        string? eventType,
        string? sourceId)
    {
        bool passed;
        try
        {
            passed = assertion();
        }
        catch (Exception cause)
        {
            throw new ContractViolationError(kind, name, Id, eventType, sourceId, cause);
        }

        if (!passed)
        {
            throw new ContractViolationError(kind, name, Id, eventType, sourceId);
        }
    }
}
