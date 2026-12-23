namespace XState;

/// <summary>
/// The reasons one state gave for refusing an event (xstate v6 <c>TransitionRejection</c>).
/// </summary>
/// <param name="Source">The id of the state whose transition rejected the event.</param>
/// <param name="Reasons">
/// The rejection reasons, in declaration order. Never empty. A reason is a
/// <see cref="MachineEvent"/>: its <see cref="MachineEvent.Type"/> names the rejection and the
/// record's other members carry its payload.
/// </param>
public sealed record TransitionRejection(string Source, IReadOnlyList<MachineEvent> Reasons)
{
    public bool Equals(TransitionRejection? other) =>
        other is not null && Source == other.Source && Reasons.SequenceEqual(other.Reasons);

    public override int GetHashCode() => HashCode.Combine(Source, Reasons.Count);
}

/// <summary>The outcome of <see cref="StateMachine{TContext}.Check"/>.</summary>
public enum TransitionCheckStatus
{
    /// <summary>At least one transition accepts the event and no state rejects it.</summary>
    Accepted,

    /// <summary>No transition accepts or rejects the event, or the snapshot is not active.</summary>
    Unhandled,

    /// <summary>At least one state rejects the event and no transition accepts it.</summary>
    Rejected,

    /// <summary>At least one transition accepts the event and another state rejects it.</summary>
    Partial
}

/// <summary>
/// Whether a machine would accept an event (xstate v6 <c>TransitionCheck</c>).
/// <see cref="Rejections"/> holds one group per rejecting state for
/// <see cref="TransitionCheckStatus.Rejected"/> and <see cref="TransitionCheckStatus.Partial"/>,
/// and is empty otherwise.
/// </summary>
public sealed record TransitionCheck(TransitionCheckStatus Status, IReadOnlyList<TransitionRejection> Rejections)
{
    public static TransitionCheck Accepted { get; } = new(TransitionCheckStatus.Accepted, []);

    public static TransitionCheck Unhandled { get; } = new(TransitionCheckStatus.Unhandled, []);

    public bool Equals(TransitionCheck? other) =>
        other is not null && Status == other.Status && Rejections.SequenceEqual(other.Rejections);

    public override int GetHashCode() => HashCode.Combine(Status, Rejections.Count);
}

/// <summary>
/// <c>xstate.rejection</c>: the built-in event a machine emits, as an <see cref="EmitEffect"/>,
/// when it rejects an event in whole or in part (xstate v6 <c>RejectionEmittedEvent</c>).
/// </summary>
/// <param name="Event">The event that was rejected.</param>
/// <param name="Rejections">One group per rejecting state.</param>
public sealed record RejectionEvent(MachineEvent Event, IReadOnlyList<TransitionRejection> Rejections) : MachineEvent
{
    public override string Type => ReservedNames.Rejection;

    public bool Equals(RejectionEvent? other) =>
        other is not null && Event == other.Event && Rejections.SequenceEqual(other.Rejections);

    public override int GetHashCode() => HashCode.Combine(Event, Rejections.Count);
}

/// <summary>
/// <c>xstate.rejection.actor</c>: an invoked child rejected an event. The host relays it to the
/// parent for a child spawned with <see cref="SpawnEffect.RelayRejections"/>, which the invoke's
/// <c>onRejection</c> transitions select.
/// </summary>
/// <param name="ActorId">The child's id.</param>
/// <param name="Event">The event the child rejected.</param>
/// <param name="Rejections">The child's rejection groups.</param>
/// <param name="SessionId">The child's incarnation token; see <see cref="DoneActorEvent"/>.</param>
public sealed record RejectionActorEvent(
    string ActorId,
    MachineEvent Event,
    IReadOnlyList<TransitionRejection> Rejections,
    string? SessionId = null) : MachineEvent
{
    public override string Type => ReservedNames.RejectionActor;

    public bool Equals(RejectionActorEvent? other) =>
        other is not null && ActorId == other.ActorId && Event == other.Event &&
        SessionId == other.SessionId && Rejections.SequenceEqual(other.Rejections);

    public override int GetHashCode() => HashCode.Combine(ActorId, Event, SessionId, Rejections.Count);
}

internal static class Rejections
{
    internal const string InvalidReasonsMessage =
        "Reject(...) requires a nonempty list of rejection reasons, each with a type.";

    /// <summary>
    /// rejections.ts <c>reject</c>: the reasons must be a nonempty list of events with a type.
    /// Returns an immutable copy.
    /// </summary>
    internal static IReadOnlyList<MachineEvent> Validate(IReadOnlyList<MachineEvent>? reasons)
    {
        if (reasons is null || reasons.Count == 0 ||
            reasons.Any(r => r is null || string.IsNullOrEmpty(r.Type)))
        {
            throw new InvalidOperationException(InvalidReasonsMessage);
        }

        return [.. reasons];
    }
}
