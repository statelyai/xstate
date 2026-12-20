# Rejections

A transition can reject an event with one or more reasons instead of handling it. This is the port
of XState v6 typed transition rejections.

## Reject an event

Call `Reject(...)` on a transition. Combine it with `Guard(...)` to reject conditionally:

```csharp
var checkout = Machine.Create<CheckoutContext>("checkout")
    .Context(_ => new CheckoutContext(Email: "", Balance: 20, Total: 50))
    .Initial("editing")
    .State("editing", s => s
        .On<SubmitOrder>(t => t
            .Guard(a => a.Context.Email.Length == 0)
            .Reject(new EmailRequired()))
        .On<SubmitOrder>(t => t
            .Guard(a => a.Context.Balance < a.Context.Total)
            .Reject(a => [new BalanceInsufficient(a.Context.Balance, a.Context.Total)]))
        .On<SubmitOrder>(t => t.Target("submitting")))
    .State("submitting")
    .Build();

public sealed record CheckoutContext(string Email, int Balance, int Total);

public sealed record SubmitOrder : MachineEvent
{
    public override string Type => "submit";
}

public sealed record EmailRequired : MachineEvent
{
    public override string Type => "email.required";
}

public sealed record BalanceInsufficient(int Available, int Required) : MachineEvent
{
    public override string Type => "balance.insufficient";
}
```

A reason is a `MachineEvent`, the same type the port uses for events and emitted events. Its `Type`
names the rejection and the record's other members carry the payload. Pattern match on the record
type to read a payload.

`Reject(params MachineEvent[])` declares fixed reasons. `Reject(args => [...])` computes them from
the context, the typed event and the state input when the transition is selected. Both require at
least one reason.

A selected rejecting transition consumes the event along its state's ancestor path: parent
handlers do not run. A guard that fails moves selection to the next candidate, as for any other
transition.

A rejecting transition changes nothing, so it cannot also declare `Target`, actions (`Assign`, `Do`,
`Raise`, `SendTo`, `Emit`, `Log`), `Input`, `Reenter`, `Internal`, `External` or `Ensures`. `Build()` throws if
it does. Computed reasons that resolve to an empty list throw `InvalidOperationException` when the
transition is selected.

## Check an event

`machine.Check(state, evt)` runs transition selection only. No action runs, no effect is produced,
and `state` is not changed.

```csharp
var state = checkout.GetInitialState().State;
var check = checkout.Check(state, new SubmitOrder());

// check.Status == TransitionCheckStatus.Rejected
// check.Rejections[0].Source == "checkout.editing"
// check.Rejections[0].Reasons[0] is EmailRequired
```

| Status | Meaning |
| --- | --- |
| `Accepted` | At least one transition accepts the event and no state rejects it. |
| `Rejected` | At least one state rejects the event and no transition accepts it. |
| `Partial` | At least one transition accepts the event and another state rejects it. |
| `Unhandled` | No transition accepts or rejects the event. A snapshot that is not active also returns this status. |

`Rejected` and `Partial` results carry `Rejections`, one `TransitionRejection(Source, Reasons)`
group per rejecting state. `Source` is the rejecting state's id. A selected transition with no
target and no actions counts as accepting.

## The `xstate.rejection` emitted event

When `Transition` rejects an event in whole or in part, its effects include an `EmitEffect` whose
event is `RejectionEvent(Event, Rejections)`, with type `xstate.rejection`. It comes after the
effects of the event's own microstep and before those of later microsteps.

The rejected event can be an event sent to the machine, an invoke lifecycle event such as
`DoneActorEvent`, or the event of a delayed raise or `After` transition that a `TimerEvent`
delivered. Rejections of events raised without a delay, and of eventless transitions, are not
reported. A rejecting eventless transition still blocks fallback to its ancestors.

A rejected `xstate.error.*` event counts as handled, so it does not fail the machine.

## Parallel states

Each region selects its transition independently. A rejection blocks parent fallback on its own
path and does not stop accepting transitions in other regions. Sending an event whose check
result is `Partial` runs the accepting transitions and reports the rejecting regions.

The usual conflict rules apply. An accepting transition can exit a shared ancestor and the
rejecting region with it. A region that has no transition for the event does not cause partial
acceptance.

## Rejections across actors

A child's rejection consumes the event inside the child. To react in the parent, declare
`onRejection` on the invoke. It selects `RejectionActorEvent`, with type `xstate.rejection.actor`,
carrying the child's `ActorId`, the rejected `Event` and its `Rejections`:

```csharp
var form = Machine.Create("form")
    .Root(r => r.On("submit", t => t.Reject(new EmailRequired())))
    .Build();

var received = new List<RejectionActorEvent>();

var parent = Machine.Create("parent")
    .Actor("form", form)
    .Root(r => r.Invoke(
        "form",
        id: "form",
        onRejection: t => t.Do(a => received.Add((RejectionActorEvent)a.Event))))
    .Build();
```

An invoke with `onRejection` sets `SpawnEffect.RelayRejections`. For such a child, the host
relays every `RejectionEvent` the child emits to the parent as a `RejectionActorEvent` whose
`SessionId` is the child's incarnation token. Without `onRejection`, the parent receives nothing.
`DeterministicInterpreter` in `XState.TestKit` relays this way.

The flag is recorded as `ChildRecord.RelayRejections` and persisted as `"relayRejections": true`
in the child's entry. `Restore` returns it as `ChildToRestore.RelayRejections`, so a host keeps
relaying after a restore. A durable checkpoint keeps a pending `RejectionActorEvent` in its inbox
under the same rules as done, error and timeout events.

## JSON definitions

`MachineConfig.FromJson` reads guarded `reject` branches. A failed guard tries the next branch. A
passing guard with `reject` consumes the event and skips later branches and parent fallback:

```json
{
  "initial": "editing",
  "states": {
    "editing": {
      "on": {
        "submit": [
          {
            "guard": { "type": "emailMissing" },
            "reject": [{ "type": "email.required" }]
          },
          { "target": "submitting" }
        ]
      }
    },
    "submitting": {}
  }
}
```

Each reason becomes a `NamedEvent` whose `Data` is the whole reason object as a `JsonElement`.
`reject` must be a nonempty array of objects with a nonempty string `type`. A rejecting branch cannot also
declare `target`, `context`, `actions`, `input` or `reenter`. Reason payloads cannot contain
`@expr` or `@code` values at any depth. An invoke reads `onRejection` like `onSnapshot`.

`MachineConfig.ToJson` writes fixed reasons of a builder machine as a `reject` array, and computed
reasons as an opaque `@code` marker.

## Differences from XState v6

- The port has no actor runtime, so there is no `onRejection` actor option and no inspection
  event. Read `RejectionEvent` from the effects instead.
- The port has no rejection schemas. A JSON config with a non-empty `schemas` object throws
  `NotSupportedException`.
