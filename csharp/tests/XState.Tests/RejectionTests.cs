using System.Text.Json;
using System.Text.Json.Nodes;
using XState.Durable;
using XState.Json;
using XState.Persistence;
using XState.TestKit;
using Xunit;

namespace XState.Tests;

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

public sealed record CheckoutContext(string Email, int Balance, int Total);

/// <summary>
/// Typed transition rejections, <c>Check</c>, the <c>xstate.rejection</c> emitted event and invoke
/// <c>onRejection</c>. Ported from xstate v6 <c>packages/core/test/rejections.test.ts</c>
/// (fde9eff, 3473a5d, 54002ab).
/// </summary>
public class RejectionTests
{
    private static MachineEvent Ev(string type) => new NamedEvent(type);

    private static NamedEvent Blocked => new("blocked");

    private static RejectionEvent EmittedRejection(TransitionResult<Unit> result) =>
        Assert.IsType<RejectionEvent>(Assert.Single(result.Effects.OfType<EmitEffect>()).Event);

    // --- Selection ---

    [Fact]
    public void A_rejection_consumes_the_event_before_parent_fallback()
    {
        var parentRan = false;
        var machine = Machine.Create("checkout")
            .Root(r => r.On("submit", t => t.Do(_ => parentRan = true)))
            .Initial("editing")
            .State("editing", s => s
                .On("submit", t => t.Reject(new EmailRequired(), new BalanceInsufficient(20, 50))))
            .Build();

        var state = machine.GetInitialState().State;
        var expected = new TransitionRejection(
            "checkout.editing", [new EmailRequired(), new BalanceInsufficient(20, 50)]);

        Assert.Equal(
            new TransitionCheck(TransitionCheckStatus.Rejected, [expected]),
            machine.Check(state, Ev("submit")));

        var result = machine.Transition(state, Ev("submit"));
        Assert.True(result.State.Matches("editing"));
        Assert.False(parentRan);
        Assert.DoesNotContain(result.Effects, e => e is ActionEffect);

        var emitted = EmittedRejection(result);
        Assert.Equal("xstate.rejection", emitted.Type);
        Assert.Equal(new RejectionEvent(Ev("submit"), [expected]), emitted);
    }

    [Fact]
    public void A_failed_guard_falls_through_to_the_next_branch_and_the_parent()
    {
        var blocked = true;
        var machine = Machine.Create("m")
            .Root(r => r.On("submit", t => t.Target(".submitted")))
            .Initial("editing")
            .State("editing", s => s.On("submit", t => t.Guard(_ => blocked).Reject(Blocked)))
            .State("submitted")
            .Build();

        var state = machine.GetInitialState().State;
        Assert.Equal(TransitionCheckStatus.Rejected, machine.Check(state, Ev("submit")).Status);

        blocked = false;
        Assert.Equal(TransitionCheck.Accepted, machine.Check(state, Ev("submit")));
        var result = machine.Transition(state, Ev("submit"));
        Assert.True(result.State.Matches("submitted"));
        Assert.Empty(result.Effects.OfType<EmitEffect>());
    }

    [Fact]
    public void Computed_reasons_read_the_context_and_the_typed_event()
    {
        var machine = Machine.Create<CheckoutContext>("checkout")
            .Context(_ => new CheckoutContext("", 20, 50))
            .Initial("editing")
            .State("editing", s => s
                .On<SubmitOrder>(t => t
                    .Guard(a => a.Context.Email.Length == 0 || a.Context.Balance < a.Context.Total)
                    .Reject(a => a.Context.Email.Length == 0
                        ? [new EmailRequired(), new BalanceInsufficient(a.Context.Balance, a.Context.Total)]
                        : [new BalanceInsufficient(a.Context.Balance, a.Context.Total)]))
                .On<SubmitOrder>(t => t.Target("submitting")))
            .State("submitting")
            .Build();

        var state = machine.GetInitialState().State;
        var check = machine.Check(state, new SubmitOrder());

        Assert.Equal(TransitionCheckStatus.Rejected, check.Status);
        var reasons = Assert.Single(check.Rejections).Reasons;
        Assert.IsType<EmailRequired>(reasons[0]);
        Assert.Equal(new BalanceInsufficient(20, 50), reasons[1]);

        var funded = state with { Context = new CheckoutContext("a@b.c", 100, 50) };
        Assert.True(machine.Transition(funded, new SubmitOrder()).State.Matches("submitting"));
    }

    /// <summary>Mirrors the checkout sample in docs/rejections.md.</summary>
    [Fact]
    public void Docs_checkout_sample()
    {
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

        var state = checkout.GetInitialState().State;
        var check = checkout.Check(state, new SubmitOrder());

        Assert.Equal(TransitionCheckStatus.Rejected, check.Status);
        Assert.Equal("checkout.editing", check.Rejections[0].Source);
        Assert.IsType<EmailRequired>(check.Rejections[0].Reasons[0]);

        var withEmail = state with { Context = state.Context with { Email = "a@b.c" } };
        Assert.Equal(
            [new BalanceInsufficient(20, 50)],
            checkout.Check(withEmail, new SubmitOrder()).Rejections[0].Reasons);

        var funded = withEmail with { Context = withEmail.Context with { Balance = 50 } };
        Assert.True(checkout.Transition(funded, new SubmitOrder()).State.Matches("submitting"));
    }

    /// <summary>Mirrors the JSON sample in docs/rejections.md.</summary>
    [Theory]
    [InlineData(true, "editing")]
    [InlineData(false, "submitting")]
    public void Docs_json_sample(bool emailMissing, string expected)
    {
        var machine = MachineConfig.FromJson(
            """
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
            """,
            new MachineImplementations<JsonElement>().Guard("emailMissing", _ => emailMissing));

        Assert.Equal(expected, machine.Transition(machine.GetInitialState().State, Ev("submit")).State.Value);
    }

    [Fact]
    public void A_selected_targetless_transition_without_actions_is_accepted()
    {
        var machine = Machine.Create("m").Root(r => r.On("go")).Build();

        Assert.Equal(TransitionCheck.Accepted, machine.Check(machine.GetInitialState().State, Ev("go")));
    }

    [Fact]
    public void Parallel_regions_that_disagree_accept_partially_and_run_only_the_accepting_region()
    {
        var recorded = 0;
        var machine = Machine.Create("parallel")
            .Root(r => r.AsParallel())
            .State("payment", s => s.On("submit", t => t.Reject(Blocked)))
            .State("activity", s => s
                .Initial("idle")
                .State("idle", i => i.On("submit", t => t.Do(_ => recorded++).Target("recorded")))
                .State("recorded"))
            .State("unrelated")
            .Build();

        var state = machine.GetInitialState().State;
        var check = machine.Check(state, Ev("submit"));

        Assert.Equal(
            new TransitionCheck(
                TransitionCheckStatus.Partial,
                [new TransitionRejection("parallel.payment", [Blocked])]),
            check);
        Assert.Equal(0, recorded);

        var result = machine.Transition(state, Ev("submit"));
        foreach (var action in result.Effects.OfType<ActionEffect>())
        {
            action.Exec();
        }

        Assert.Equal(1, recorded);
        Assert.True(result.State.Matches("activity.recorded"));
        Assert.Equal([new TransitionRejection("parallel.payment", [Blocked])], EmittedRejection(result).Rejections);
    }

    [Fact]
    public void The_rejection_is_emitted_after_the_events_own_microstep()
    {
        var machine = Machine.Create("parallel")
            .Root(r => r.AsParallel())
            .State("payment", s => s.On("submit", t => t.Reject(Blocked)))
            .State("activity", s => s.On("submit", t => t.Emit(Ev("recorded")).Raise(Ev("next"))))
            .State("log", s => s.On("next", t => t.Emit(Ev("after"))))
            .Build();

        var effects = machine.Transition(machine.GetInitialState().State, Ev("submit")).Effects;

        Assert.Equal(
            ["recorded", "xstate.rejection", "after"],
            effects.OfType<EmitEffect>().Select(e => e.Event.Type));
    }

    [Fact]
    public void Unknown_events_and_terminal_snapshots_are_unhandled()
    {
        var machine = Machine.Create("m")
            .Initial("active")
            .State("active", s => s
                .On("go", t => t.Reject(Blocked))
                .On("finish", t => t.Target("done")))
            .Final("done")
            .Build();

        var state = machine.GetInitialState().State;
        Assert.Equal(TransitionCheck.Unhandled, machine.Check(state, Ev("unknown")));

        var done = machine.Transition(state, Ev("finish")).State;
        Assert.Equal(TransitionCheck.Unhandled, machine.Check(done, Ev("go")));
    }

    [Fact]
    public void Check_runs_no_action_and_leaves_the_snapshot_unchanged()
    {
        var calls = 0;
        var machine = Machine.Create<CheckoutContext>("m")
            .Context(_ => new CheckoutContext("", 0, 0))
            .Initial("a")
            .State("a", s => s.On("go", t => t
                .Assign(a => { calls++; return a.Context with { Total = 1 }; })
                .Do(_ => calls++)
                .Target("b")))
            .State("b")
            .Build();

        var state = machine.GetInitialState().State;

        Assert.Equal(TransitionCheck.Accepted, machine.Check(state, Ev("go")));
        Assert.Equal(0, calls);
        Assert.True(state.Matches("a"));
        Assert.Equal(0, state.Context.Total);
    }

    [Fact]
    public void A_rejecting_eventless_transition_blocks_fallback_without_looping_or_reporting()
    {
        var machine = Machine.Create("m")
            .Root(r => r.Always(t => t.Target(".escaped")))
            .Initial("idle")
            .State("idle", s => s.Always(t => t.Reject(Blocked)))
            .State("escaped")
            .Build();

        var (state, effects) = machine.GetInitialState();

        Assert.True(state.Matches("idle"));
        Assert.Equal(SnapshotStatus.Active, state.Status);
        Assert.Empty(effects.OfType<EmitEffect>());
    }

    [Fact]
    public void A_rejected_error_event_does_not_fail_the_machine()
    {
        var machine = Machine.Create("m")
            .Initial("a")
            .State("a", s => s.OnError(t => t.Reject(Blocked)))
            .Build();

        var result = machine.Transition(
            machine.GetInitialState().State, new ErrorPlatformEvent("execution", new Exception("boom")));

        Assert.Equal(SnapshotStatus.Active, result.State.Status);
        Assert.Equal("xstate.error.execution", EmittedRejection(result).Event.Type);
    }

    [Fact]
    public void A_delayed_transition_reports_its_rejection_with_the_delayed_event()
    {
        var machine = Machine.Create("delayed")
            .Initial("waiting")
            .State("waiting", s => s.After(TimeSpan.FromMilliseconds(10), t => t.Reject(Blocked)))
            .Build();

        var state = machine.GetInitialState().State;
        var result = machine.Transition(state, new TimerEvent(Assert.Single(state.Timers).Key));

        var emitted = EmittedRejection(result);
        Assert.Equal(new AfterEvent("10", "delayed.waiting"), emitted.Event);
        Assert.Equal([new TransitionRejection("delayed.waiting", [Blocked])], emitted.Rejections);
    }

    [Fact]
    public void Rejections_of_ordinary_raised_events_are_not_reported()
    {
        var machine = Machine.Create("m")
            .Initial("idle")
            .State("idle", s => s
                .On("go", t => t.Raise(Ev("inner")))
                .On("inner", t => t.Reject(Blocked)))
            .Build();

        var result = machine.Transition(machine.GetInitialState().State, Ev("go"));

        Assert.Empty(result.Effects.OfType<EmitEffect>());
    }

    [Fact]
    public void A_rejected_child_completion_is_reported_as_a_lifecycle_event()
    {
        var child = Machine.Create("child").Initial("done").Final("done").Build();
        var machine = Machine.Create("parent")
            .Actor("child", child)
            .Initial("running")
            .State("running", s => s.Invoke("child", id: "child", onDone: t => t.Reject(Blocked)))
            .Build();

        var state = machine.GetInitialState().State;
        var result = machine.Transition(state, new DoneActorEvent("child", null, state.Children[0].Incarnation));

        var emitted = EmittedRejection(result);
        Assert.Equal("xstate.done.actor", emitted.Event.Type);
        Assert.Equal([new TransitionRejection("parent.running", [Blocked])], emitted.Rejections);
    }

    // --- Validation ---

    [Fact]
    public void A_rejecting_transition_cannot_change_anything()
    {
        Assert.Contains("cannot have a target", Assert.Throws<InvalidOperationException>(() => Machine.Create("m")
            .Initial("a")
            .State("a", s => s.On("go", t => t.Reject(Blocked).Target("b")))
            .State("b")
            .Build()).Message);

        Assert.Throws<InvalidOperationException>(() => Machine.Create("m")
            .Root(r => r.On("go", t => t.Assign(a => a.Context).Reject(Blocked)))
            .Build());

        Assert.Throws<InvalidOperationException>(() => Machine.Create("m")
            .Root(r => r.On("go", t => t.Reject(Blocked).Input(1)))
            .Build());

        Assert.Throws<InvalidOperationException>(() => Machine.Create("m")
            .Initial("a")
            .State("a", s => s.On("go", t => t.Reject(Blocked).Reenter()))
            .Build());

        // A rejection takes no microstep, so a postcondition on it would never run.
        Assert.Throws<InvalidOperationException>(() => Machine.Create("m")
            .Root(r => r.On("go", t => t.Reject(Blocked).Ensures("never", (_, _, _) => true)))
            .Build());
    }

    [Fact]
    public void Reasons_must_be_a_nonempty_list_of_typed_events()
    {
        Assert.Contains("nonempty", Assert.Throws<InvalidOperationException>(() =>
            Machine.Create("m").Root(r => r.On("go", t => t.Reject())).Build()).Message);

        var machine = Machine.Create("m").Root(r => r.On("go", t => t.Reject(_ => []))).Build();
        var state = machine.GetInitialState().State;

        Assert.Contains("nonempty", Assert.Throws<InvalidOperationException>(() => machine.Check(state, Ev("go"))).Message);
        Assert.Throws<InvalidOperationException>(() => machine.Transition(state, Ev("go")));
    }

    // --- JSON ---

    private const string GuardedJson =
        """
        {
          "id": "json",
          "initial": "editing",
          "states": {
            "editing": {
              "on": {
                "submit": [
                  {
                    "guard": { "type": "insufficientBalance" },
                    "reject": [{ "type": "balance.insufficient", "available": 20, "required": 50 }]
                  },
                  { "target": "submitted" }
                ]
              }
            },
            "submitted": {}
          }
        }
        """;

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void Json_guarded_reject_branches_block_or_fall_through(bool insufficient)
    {
        var machine = MachineConfig.FromJson(
            GuardedJson,
            new MachineImplementations<JsonElement>().Guard("insufficientBalance", _ => insufficient));
        var state = machine.GetInitialState().State;

        var check = machine.Check(state, Ev("submit"));
        Assert.Equal(insufficient ? TransitionCheckStatus.Rejected : TransitionCheckStatus.Accepted, check.Status);
        Assert.Equal(insufficient ? "editing" : "submitted", machine.Transition(state, Ev("submit")).State.Value);

        if (insufficient)
        {
            var group = Assert.Single(check.Rejections);
            Assert.Equal("json.editing", group.Source);
            var reason = Assert.IsType<NamedEvent>(Assert.Single(group.Reasons));
            Assert.Equal("balance.insufficient", reason.Type);
            Assert.Equal(50, ((JsonElement)reason.Data!).GetProperty("required").GetInt32());
        }

        Assert.True(JsonNode.DeepEquals(JsonNode.Parse(GuardedJson), JsonNode.Parse(MachineConfig.ToJsonString(machine))));
    }

    [Theory]
    [InlineData("""{ "on": { "go": { "reject": [] } } }""", "nonempty")]
    [InlineData("""{ "on": { "go": { "reject": [{ "kind": "blocked" }] } } }""", "nonempty")]
    [InlineData("""{ "on": { "go": [{ "reject": null }, { "target": ".a" }] }, "initial": "a", "states": { "a": {} } }""", "nonempty")]
    [InlineData("""{ "on": { "go": { "reject": [{ "type": "" }] } } }""", "nonempty")]
    [InlineData("""{ "on": { "go": { "reject": [{ "type": "blocked" }], "target": ".a" } }, "initial": "a", "states": { "a": {} } }""", "cannot have")]
    [InlineData("""{ "on": { "go": { "reject": [{ "type": "blocked" }], "actions": [] } } }""", "cannot have")]
    public void Json_rejects_malformed_reject_branches(string json, string message)
    {
        Assert.Contains(message, Assert.Throws<InvalidOperationException>(() => MachineConfig.FromJson(json)).Message);
    }

    [Fact]
    public void Json_reject_payload_expressions_are_not_supported()
    {
        Assert.Throws<NotSupportedException>(() => MachineConfig.FromJson(
            """{ "on": { "go": { "reject": [{ "type": "blocked", "count": { "@expr": "context.count" } }] } } }"""));
        Assert.Throws<NotSupportedException>(() => MachineConfig.FromJson(
            """{ "on": { "go": { "reject": [{ "type": "blocked", "details": { "items": [{ "@expr": "context.count" }] } }] } } }"""));
    }

    [Fact]
    public void A_suffixed_child_rejection_key_is_obsolete()
    {
        Assert.Throws<ArgumentException>(() => Machine.Create("m")
            .Root(r => r.On("xstate.rejection.actor.form", t => t.Target("#m")))
            .Build());
        Assert.ThrowsAny<Exception>(() => MachineConfig.FromJson(
            """{ "id": "m", "on": { "xstate.rejection.actor.form": {} } }"""));
    }

    [Theory]
    [InlineData("""{"Rejections":"bad"}""")]
    [InlineData("""{"Rejections":[{"Source":"form","Reasons":[]}]}""")]
    [InlineData("""{"Rejections":[{"Source":"form","Reasons":"bad"}]}""")]
    [InlineData("""{"Rejections":[{"Source":"form"}]}""")]
    [InlineData("""{"Rejections":[{"Source":"form","Reasons":[{}]}]}""")]
    [InlineData("""{"Rejections":[{"Source":"form","Reasons":[{"type":""}]}]}""")]
    [InlineData("""{"Rejections":[{"Source":"form","Reasons":[{"type":"","@event":"Unregistered"}]}]}""")]
    public void A_persisted_rejection_requires_nonempty_reasons(string rejections)
    {
        var options = SnapshotJson.DefaultOptions(typeof(EmailRequired));
        var valid = JsonNode.Parse(JsonSerializer.Serialize<MachineEvent>(
            new RejectionActorEvent("form", Ev("submit"), [new TransitionRejection("form", [new EmailRequired()])], "s1"),
            options))!.AsObject();
        valid["Rejections"] = JsonNode.Parse(rejections)!["Rejections"]!.DeepClone();

        Assert.Throws<InvalidSnapshotException>(() => JsonSerializer.Deserialize<MachineEvent>(valid.ToJsonString(), options));
    }

    [Fact]
    public void A_persisted_reason_of_an_unregistered_type_reads_back_as_a_named_event()
    {
        var json = """{"type":"xstate.rejection.actor","@event":"RejectionActorEvent","ActorId":"form","Event":{"type":"submit"},"Rejections":[{"Source":"form","Reasons":[{"type":"email.required","@event":"Unregistered"}]}]}""";

        var restored = Assert.IsType<RejectionActorEvent>(
            JsonSerializer.Deserialize<MachineEvent>(json, SnapshotJson.DefaultOptions()));

        Assert.Equal("email.required", Assert.IsType<NamedEvent>(Assert.Single(restored.Rejections[0].Reasons)).Type);
    }

    [Fact]
    public void A_persisted_rejection_event_reason_keeps_its_type()
    {
        var options = SnapshotJson.DefaultOptions(typeof(EmailRequired));
        var inner = new RejectionEvent(Ev("submit"), [new TransitionRejection("form", [new EmailRequired()])]);
        var rejection = new RejectionActorEvent("form", Ev("submit"), [new TransitionRejection("form", [inner])], "s1");

        var restored = JsonSerializer.Deserialize<MachineEvent>(
            JsonSerializer.Serialize<MachineEvent>(rejection, options), options);

        Assert.Equal(rejection, restored);
        Assert.IsType<RejectionEvent>(
            Assert.Single(Assert.IsType<RejectionActorEvent>(restored).Rejections[0].Reasons));
    }

    [Fact]
    public void A_builder_machine_exports_fixed_reasons_as_a_reject_array()
    {
        var machine = Machine.Create("m")
            .Root(r => r
                .On("go", t => t.Reject(new BalanceInsufficient(20, 50), new NamedEvent("blocked")))
                .On("other", t => t.Reject(_ => [Blocked])))
            .Build();

        var on = JsonNode.Parse(MachineConfig.ToJsonString(machine))!["on"]!;

        Assert.True(JsonNode.DeepEquals(
            JsonNode.Parse("""[{ "type": "balance.insufficient", "Available": 20, "Required": 50 }, { "type": "blocked" }]"""),
            on["go"]!["reject"]));
        Assert.Equal("<opaque>", (string?)on["other"]!["reject"]!["@code"]);
    }

    // --- Rejections across actors ---

    private static StateMachine<Unit> Form() =>
        Machine.Create("form").Root(r => r.On("submit", t => t.Reject(new EmailRequired()))).Build();

    private static StateMachine<Unit> FormParent(List<RejectionActorEvent> received, bool relay = true) =>
        Machine.Create("parent")
            .Actor("form", Form())
            .Root(r => r.Invoke(
                "form",
                id: "form",
                onRejection: relay ? t => t.Do(a => received.Add((RejectionActorEvent)a.Event)) : null))
            .Build();

    [Fact]
    public void An_invoke_with_onRejection_asks_the_host_to_relay_rejections()
    {
        var (state, effects) = FormParent([]).GetInitialState();

        Assert.True(Assert.Single(effects.OfType<SpawnEffect>()).RelayRejections);
        Assert.True(Assert.Single(state.Children).RelayRejections);

        var (plain, plainEffects) = FormParent([], relay: false).GetInitialState();
        Assert.False(Assert.Single(plainEffects.OfType<SpawnEffect>()).RelayRejections);
        Assert.False(Assert.Single(plain.Children).RelayRejections);
    }

    [Fact]
    public void A_child_rejection_reaches_the_invoke_onRejection()
    {
        var received = new List<RejectionActorEvent>();
        var actor = DeterministicInterpreter.Start(FormParent(received));
        var incarnation = ((State<Unit>)actor.RootSnapshot).Children[0].Incarnation;

        actor.SendTo("form", Ev("submit"));

        Assert.Equal(
            [new RejectionActorEvent("form", Ev("submit"), [new TransitionRejection("form", [new EmailRequired()])], incarnation)],
            received);
    }

    [Fact]
    public void Without_onRejection_the_parent_receives_nothing()
    {
        var received = new List<RejectionActorEvent>();
        var actor = DeterministicInterpreter.Start(FormParent(received, relay: false));

        actor.SendTo("form", Ev("submit"));

        Assert.Empty(received);
        Assert.Contains(actor.Emitted, e => e is RejectionEvent);
    }

    [Fact]
    public void A_json_invoke_reads_onRejection()
    {
        var parent = MachineConfig.FromJson(
            """
            {
              "id": "parent",
              "initial": "editing",
              "states": {
                "editing": { "invoke": { "src": "form", "id": "form", "onRejection": { "target": "blocked" } } },
                "blocked": {}
              }
            }
            """,
            new MachineImplementations<JsonElement>().ActorLogic("form", Form()));
        var actor = DeterministicInterpreter.Start(parent);

        actor.SendTo("form", Ev("submit"));

        Assert.True(((State<JsonElement>)actor.RootSnapshot).Matches("blocked"));
    }

    [Fact]
    public void A_rejection_from_an_earlier_incarnation_is_dropped()
    {
        var received = new List<RejectionActorEvent>();
        var machine = FormParent(received);
        var state = machine.GetInitialState().State;
        var stale = new RejectionActorEvent("form", Ev("submit"), [], "stale");

        var result = machine.Transition(state, stale);

        Assert.Empty(result.Effects);
    }

    [Fact]
    public void A_rejection_queued_for_a_stopped_child_is_dropped()
    {
        var received = new List<RejectionActorEvent>();
        var machine = Machine.Create("parent")
            .Actor("form", Form())
            .Root(r => r
                .Invoke("form", id: "form", onRejection: t => t.Do(a => received.Add((RejectionActorEvent)a.Event)))
                .On("stop", t => t.Do(new StopChildAction<Unit>(_ => "form"))))
            .Build();
        var state = machine.GetInitialState().State;
        var incarnation = state.Children[0].Incarnation;

        var stopped = machine.Transition(state, Ev("stop")).State;
        Assert.Empty(stopped.Children);

        var result = machine.Transition(
            stopped,
            new RejectionActorEvent("form", Ev("submit"), [new TransitionRejection("form", [new EmailRequired()])], incarnation));
        foreach (var effect in result.Effects.OfType<ActionEffect>())
        {
            effect.Exec();
        }

        Assert.Empty(received);
    }

    // --- Persistence ---

    [Fact]
    public void The_relay_flag_is_persisted_and_restored()
    {
        var machine = FormParent([]);
        var state = machine.GetInitialState().State;

        var persisted = machine.Persist(state, new PersistOptions { EmbedChildren = false });
        var json = SnapshotJson.Serialize(persisted);
        Assert.Equal(true, (bool?)JsonNode.Parse(json)!["children"]!["form"]!["relayRejections"]);

        var restored = machine.Restore(
            SnapshotJson.Deserialize(json), new RestoreOptions<Unit> { ContextConverter = _ => Unit.Value });
        Assert.True(Assert.Single(restored.Children).RelayRejections);
        Assert.True(Assert.Single(restored.State.Children).RelayRejections);

        var plain = FormParent([], relay: false);
        var plainJson = SnapshotJson.Serialize(
            plain.Persist(plain.GetInitialState().State, new PersistOptions { EmbedChildren = false }));
        Assert.Null(JsonNode.Parse(plainJson)!["children"]!["form"]!["relayRejections"]);
    }

    [Fact]
    public void A_persisted_relay_flag_must_be_true_when_present()
    {
        var json =
            """{"status":"active","value":{},"context":null,"children":{"form":{"address":"parent/form","src":"form","relayRejections":false,"remote":true}},"timers":[]}""";

        Assert.Throws<InvalidSnapshotException>(() => SnapshotJson.Deserialize(json));
    }

    [Fact]
    public async Task A_durable_checkpoint_keeps_a_relayed_rejection_for_a_live_child()
    {
        var execution = new DurableExecution<Unit>(FormParent([]), new SpawningHost());
        var (state, effects) = execution.InitialTransition();
        await execution.ExecuteEffects(effects);

        var rejection = new RejectionActorEvent(
            "form", Ev("submit"), [new TransitionRejection("form", [new EmailRequired()])], state.Children[0].Incarnation);
        execution.ReportRootEvent(rejection);
        execution.ReportRootEvent(rejection with { ActorId = "gone" });

        var options = SnapshotJson.DefaultOptions(typeof(EmailRequired));
        var checkpoint = JsonSerializer.Deserialize<DurableCheckpoint>(
            JsonSerializer.Serialize(execution.Checkpoint(state, new PersistOptions { EmbedChildren = false }), options),
            options)!;

        Assert.Equal(rejection, Assert.Single(checkpoint.Inbox).Event);
    }

    /// <summary>Accepts spawns and starts; children never run.</summary>
    private sealed class SpawningHost : IDurableHost
    {
        public ValueTask SpawnActor(DurableEffect effect, SpawnEffect spawn) => default;

        public ValueTask StartActor(DurableEffect effect, StartEffect start) => default;

        public ValueTask ExecuteAction(DurableEffect effect, ActionEffect action) => default;

        public ValueTask<MachineEvent> WaitForEvent(DurableWait wait, CancellationToken cancellationToken) =>
            throw new NotSupportedException();
    }
}
