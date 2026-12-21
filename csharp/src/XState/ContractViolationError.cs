namespace XState;

/// <summary>
/// Thrown when a named machine invariant or transition postcondition fails (xstate v6
/// <c>ContractViolationError</c>). A predicate that throws is reported as a failure, with the
/// thrown exception as <see cref="Exception.InnerException"/>. Experimental: the contract API may
/// change in a minor release.
/// </summary>
public sealed class ContractViolationError : InvalidOperationException
{
    /// <summary>Whether an invariant or a postcondition failed.</summary>
    public ContractKind Kind { get; }

    /// <summary>The name of the failed assertion.</summary>
    public string Assertion { get; }

    /// <summary>The id of the machine that declares the assertion.</summary>
    public string MachineId { get; }

    /// <summary>
    /// The type of the event being processed, or null when no event was processed (an invariant
    /// checked on a restored snapshot).
    /// </summary>
    public string? EventType { get; }

    /// <summary>
    /// The id of the transition's source state for a failed postcondition; null for an invariant.
    /// </summary>
    public string? SourceId { get; }

    public ContractViolationError(
        ContractKind kind,
        string assertion,
        string machineId,
        string? eventType = null,
        string? sourceId = null,
        Exception? innerException = null)
        : base(
            $"Machine \"{machineId}\" violated {KindName(kind)} \"{assertion}\"" +
            (sourceId is null ? "" : $" in state \"{sourceId}\"") +
            (eventType is null ? "." : $" processing \"{eventType}\"."),
            innerException)
    {
        Kind = kind;
        Assertion = assertion;
        MachineId = machineId;
        EventType = eventType;
        SourceId = sourceId;
    }

    private static string KindName(ContractKind kind) => kind switch
    {
        ContractKind.Invariant => "invariant",
        ContractKind.Ensures => "ensures",
        _ => throw new ArgumentOutOfRangeException(nameof(kind), kind, null)
    };
}
