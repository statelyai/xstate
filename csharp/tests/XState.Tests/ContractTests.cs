using System.Text.Json;
using XState.Builder;
using XState.Json;
using XState.Persistence;
using Xunit;

namespace XState.Tests;

public sealed record Withdraw(int Amount) : MachineEvent;

public sealed record Debit(int Amount) : MachineEvent;

/// <summary>Experimental machine contracts, ported from xstate v6 <c>contracts.test.ts</c>.</summary>
public class ContractTests
{
    private sealed record Account(int Balance, int Attempts);

    private sealed record Balance(int Value);

    private static MachineEvent Ev(string type) => new NamedEvent(type);

    private static StateMachine<Account> CreateAccount(
        Func<int, int> debit,
        List<(int Before, int After, int Amount)> debitAssertions) =>
        Machine.Create<Account>("account")
            .Context(() => new Account(100, 0))
            .Invariant("nonNegativeBalance", s => s.Context.Balance >= 0)
            .Parallel("root", root => root
                .State("ledger", s => s
                    .On<Withdraw>(t => t
                        .Guard(a => a.Event.Amount <= a.Context.Balance)
                        .Do(_ => { })
                        .Assign(a => a.Context with { Balance = a.Context.Balance - debit(a.Event.Amount) })
                        .Ensures("debitsExactAmount", (before, after, evt) =>
                        {
                            debitAssertions.Add((before.Context.Balance, after.Context.Balance, evt.Amount));
                            return after.Context.Balance == before.Context.Balance - evt.Amount;
                        })))
                .State("audit", s => s
                    .On<Withdraw>(t => t
                        .Assign(a => a.Context with { Attempts = a.Context.Attempts + 1 }))))
            .Build();

    [Fact]
    public void Only_checks_a_postcondition_when_its_transition_is_taken()
    {
        var assertions = new List<(int, int, int)>();
        var machine = CreateAccount(amount => amount, assertions);
        var initial = machine.GetInitialState().State;

        var declined = machine.Transition(initial, new Withdraw(150));
        Assert.Equal(new Account(100, 1), declined.State.Context);
        Assert.Empty(assertions);

        var accepted = machine.Transition(declined.State, new Withdraw(30));
        Assert.Equal(new Account(70, 2), accepted.State.Context);
        Assert.Equal([(100, 70, 30)], assertions);
    }

    [Fact]
    public void A_failed_postcondition_throws_before_any_snapshot_or_effect_is_returned()
    {
        var assertions = new List<(int, int, int)>();
        var machine = CreateAccount(amount => amount + 1, assertions);
        var initial = machine.GetInitialState().State;

        var error = Assert.Throws<ContractViolationError>(() => machine.Transition(initial, new Withdraw(30)));

        Assert.Equal(ContractKind.Ensures, error.Kind);
        Assert.Equal("debitsExactAmount", error.Assertion);
        Assert.Equal("account", error.MachineId);
        Assert.Equal("account.root.ledger", error.SourceId);
        Assert.Equal(nameof(Withdraw), error.EventType);
        Assert.Null(error.InnerException);
        Assert.Equal(
            "Machine \"account\" violated ensures \"debitsExactAmount\" in state \"account.root.ledger\" processing \"Withdraw\".",
            error.Message);
        // Transitions taken together in a parallel microstep share its after snapshot.
        Assert.Equal([(100, 69, 30)], assertions);
        Assert.Equal(new Account(100, 0), initial.Context);
    }

    [Fact]
    public void Detects_an_unrelated_change_alongside_a_correct_update()
    {
        var machine = Machine.Create<Account>("ledger")
            .Context(() => new Account(100, 1))
            .Root(r => r.On("withdraw", t => t
                .Assign(_ => new Account(80, 0))
                .Ensures("debitIsCorrect", (before, after, _) => after.Context.Balance == before.Context.Balance - 20)
                .Ensures("preservesAudit", (before, after, _) => after.Context.Attempts == before.Context.Attempts)))
            .Build();
        var initial = machine.GetInitialState().State;

        var error = Assert.Throws<ContractViolationError>(() => machine.Transition(initial, Ev("withdraw")));
        Assert.Equal("preservesAudit", error.Assertion);
    }

    [Fact]
    public void A_throwing_predicate_is_reported_as_a_violation_with_its_cause()
    {
        var cause = new InvalidOperationException("predicate");
        var machine = Machine.Create<Balance>("counter")
            .Context(() => new Balance(0))
            .Root(r => r.On("increment", t => t
                .Assign(_ => new Balance(1))
                .Ensures("check", (_, _, _) => throw cause)))
            .Build();
        var initial = machine.GetInitialState().State;

        var error = Assert.Throws<ContractViolationError>(() => machine.Transition(initial, Ev("increment")));
        Assert.Equal(ContractKind.Ensures, error.Kind);
        Assert.Equal("check", error.Assertion);
        Assert.Same(cause, error.InnerException);
    }

    [Fact]
    public void An_exception_from_the_transition_itself_propagates_unwrapped()
    {
        var cause = new InvalidOperationException("handler");
        var checks = 0;
        var machine = Machine.Create<Balance>("counter")
            .Context(() => new Balance(0))
            .Root(r => r.On("increment", t => t
                .Assign(_ => throw cause)
                .Ensures("check", (_, _, _) => ++checks > 0)))
            .Build();
        var initial = machine.GetInitialState().State;

        Assert.Same(cause, Assert.Throws<InvalidOperationException>(() => machine.Transition(initial, Ev("increment"))));
        Assert.Equal(0, checks);
    }

    [Fact]
    public void Validates_the_final_snapshot()
    {
        var checkedDone = 0;
        var machine = Machine.Create<bool>("finishing")
            .Context(() => true)
            .Invariant("valid", s =>
            {
                if (s.Status is SnapshotStatus.Done) checkedDone++;
                return s.Context;
            })
            .Initial("active")
            .State("active", s => s.On("finish", t => t.Assign(_ => false).Target("done")))
            .Final("done")
            .Build();
        var initial = machine.GetInitialState().State;

        var error = Assert.Throws<ContractViolationError>(() => machine.Transition(initial, Ev("finish")));
        Assert.Equal(ContractKind.Invariant, error.Kind);
        Assert.Equal("valid", error.Assertion);
        Assert.Equal("finish", error.EventType);
        Assert.Null(error.SourceId);
        Assert.Equal("Machine \"finishing\" violated invariant \"valid\" processing \"finish\".", error.Message);
        Assert.Equal(1, checkedDone);
    }

    [Fact]
    public void Stopping_skips_the_invariant_check()
    {
        var machine = Machine.Create("stoppable")
            .Invariant("active", s => s.Status is SnapshotStatus.Active)
            .Initial("idle")
            .State("idle")
            .Build();

        var stopped = machine.Stop(machine.GetInitialState().State);
        Assert.Equal(SnapshotStatus.Stopped, stopped.State.Status);
    }

    [Fact]
    public void Checks_postconditions_on_their_microstep_and_invariants_after_settling()
    {
        var machine = Machine.Create<Balance>("settling")
            .Context(() => new Balance(-1))
            .Invariant("nonNegativeBalance", s => s.Context.Value >= 0)
            .Initial("settling")
            .State("settling", s => s.Always(t => t.Assign(_ => new Balance(100)).Target("ready")))
            .State("ready", s => s.On("adjust", t => t
                .Assign(_ => new Balance(-2))
                .Target("repairing")
                .Ensures("entersRepair", (before, after, _) =>
                    Equals(before.Value, "ready") && before.Context.Value == 100 &&
                    Equals(after.Value, "repairing") && after.Context.Value == -2)))
            .State("repairing", s => s.Always(t => t.Assign(_ => new Balance(90)).Target("ready")))
            .Build();

        var initial = machine.GetInitialState().State;
        Assert.True(initial.Matches("ready"));

        var after = machine.Transition(initial, Ev("adjust")).State;
        Assert.True(after.Matches("ready"));
        Assert.Equal(90, after.Context.Value);
    }

    [Fact]
    public void A_postcondition_on_a_raised_event_sees_that_event()
    {
        var events = new List<MachineEvent>();
        var machine = Machine.Create<Balance>("raising")
            .Context(() => new Balance(100))
            .Root(r => r
                .On("start", t => t
                    .Do(_ => { })
                    .Raise(new Debit(20))
                    .Assign(_ => new Balance(90)))
                .On<Debit>(t => t
                    .Assign(a => new Balance(a.Context.Value - 1))
                    .Ensures("debitsExactAmount", (before, after, evt) =>
                    {
                        events.Add(evt);
                        return after.Context.Value == before.Context.Value - evt.Amount;
                    })))
            .Build();
        var initial = machine.GetInitialState().State;

        var error = Assert.Throws<ContractViolationError>(() => machine.Transition(initial, Ev("start")));
        Assert.Equal("debitsExactAmount", error.Assertion);
        Assert.Equal(nameof(Debit), error.EventType);
        Assert.Equal([new Debit(20)], events);
    }

    [Fact]
    public void Transitions_in_one_parallel_microstep_share_its_snapshots()
    {
        var seen = new List<(string Region, object Before, object After)>();
        var machine = Machine.Create("regions")
            .Parallel("root", root => root
                .State("left", l => l
                    .Initial("off")
                    .State("off", s => s.On("go", t => t
                        .Target("on")
                        .Ensures("left", (before, after, _) =>
                        {
                            seen.Add(("left", before, after));
                            return true;
                        })))
                    .State("on"))
                .State("right", r => r
                    .Initial("off")
                    .State("off", s => s.On("go", t => t
                        .Target("on")
                        .Ensures("right", (before, after, _) =>
                        {
                            seen.Add(("right", before, after));
                            return true;
                        })))
                    .State("on")))
            .Build();

        machine.Transition(machine.GetInitialState().State, Ev("go"));

        Assert.Equal(["left", "right"], seen.Select(s => s.Region));
        Assert.Same(seen[0].Before, seen[1].Before);
        Assert.Same(seen[0].After, seen[1].After);
        var after = (ContractSnapshot<Unit>)seen[0].After;
        var value = Assert.IsType<Dictionary<string, object>>(after.Value);
        Assert.Equal("on", Assert.IsType<Dictionary<string, object>>(value["root"])["left"]);
    }

    [Fact]
    public void Checks_initialization_a_transition_and_restored_snapshots()
    {
        var invalid = Machine.Create<Balance>("invalid")
            .Context(() => new Balance(-1))
            .Invariant("nonNegativeBalance", s => s.Context.Value >= 0)
            .Build();
        var initError = Assert.Throws<ContractViolationError>(() => invalid.GetInitialState());
        Assert.Equal("xstate.init", initError.EventType);

        var machine = Machine.Create<Balance>("balance")
            .Context(() => new Balance(1))
            .Invariant("nonNegativeBalance", s => s.Context.Value >= 0)
            .Initial("ready")
            .State("ready", s => s.On("invalid", t => t.Assign(_ => new Balance(-1))))
            .Build();
        var initial = machine.GetInitialState().State;

        var transitionError = Assert.Throws<ContractViolationError>(() => machine.Transition(initial, Ev("invalid")));
        Assert.Equal(ContractKind.Invariant, transitionError.Kind);
        Assert.Equal("invalid", transitionError.EventType);

        Assert.Equal(1, machine.Restore(machine.Persist(initial)).State.Context.Value);

        var previous = Machine.Create<Balance>("balance")
            .Context(() => new Balance(-1))
            .Initial("ready")
            .State("ready")
            .Build();
        var invalidSaved = previous.Persist(previous.GetInitialState().State);

        var restoreError = Assert.Throws<ContractViolationError>(() => machine.Restore(invalidSaved));
        Assert.Equal("nonNegativeBalance", restoreError.Assertion);
        Assert.Null(restoreError.EventType);
        Assert.Equal("Machine \"balance\" violated invariant \"nonNegativeBalance\".", restoreError.Message);
    }

    [Fact]
    public void Validates_migrated_context_on_restore()
    {
        var previous = Machine.Create<Balance>("migrating")
            .Version("1")
            .Context(() => new Balance(-1))
            .Build();
        var persisted = previous.Persist(previous.GetInitialState().State);
        var current = Machine.Create<Balance>("migrating")
            .Version("2")
            .Context(() => new Balance(0))
            .Invariant("nonNegativeBalance", s => s.Context.Value >= 0)
            .Build();

        RestoreOptions<Balance> Migrating(int balance) =>
            new() { Migrate = (snapshot, _) => snapshot with { Context = new Balance(balance) } };

        Assert.Throws<ContractViolationError>(() => current.Restore(persisted, Migrating(-2)));
        Assert.Equal(1, current.Restore(persisted, Migrating(1)).State.Context.Value);
    }

    [Fact]
    public void A_restored_child_machine_checks_its_own_invariants()
    {
        // The core hands persisted children back to the host (RestoreResult.Children); the host
        // restores each with the child's own logic, which enforces the child's invariants.
        StateMachine<Balance> Worker(bool checkedInvariant) =>
            Machine.Create<Balance>("worker")
                .Context(() => new Balance(-1))
                .Invariant("nonNegative", s => !checkedInvariant || s.Context.Value >= 0)
                .Build();
        StateMachine<Unit> Parent(bool checkedInvariant) =>
            Machine.Create("parent")
                .Actor("worker", Worker(checkedInvariant))
                .Root(r => r.Invoke("worker", id: "worker"))
                .Build();

        var previousWorker = Worker(false);
        var previous = Parent(false);
        var saved = previous.Persist(
            previous.GetInitialState().State,
            new PersistOptions { ChildSnapshot = _ => previousWorker.Persist(previousWorker.GetInitialState().State) });

        var restored = Parent(true).Restore(saved);
        var child = Assert.Single(restored.Children);

        var error = Assert.Throws<ContractViolationError>(() =>
            ((IMachineLogic)child.Logic!).Restore(child.Snapshot!));
        Assert.Equal("worker", error.MachineId);
        Assert.Equal("nonNegative", error.Assertion);
    }

    [Fact]
    public void A_failure_from_an_error_recovery_transition_is_reported()
    {
        var machine = Machine.Create<Balance>("recovering")
            .Context(() => new Balance(1))
            .Invariant("nonNegative", s => s.Context.Value >= 0)
            .Root(r => r.OnError(t => t.Assign(_ => new Balance(-1))))
            .Build();
        var initial = machine.GetInitialState().State;

        var error = Assert.Throws<ContractViolationError>(() =>
            machine.Transition(initial, new ErrorPlatformEvent("execution", new InvalidOperationException("offline"))));
        Assert.Equal("nonNegative", error.Assertion);
        Assert.Equal("xstate.error.execution", error.EventType);
    }

    [Fact]
    public void An_unhandled_error_snapshot_is_checked()
    {
        var machine = Machine.Create("failing")
            .Invariant("active", s => s.Status is SnapshotStatus.Active)
            .Build();
        var initial = machine.GetInitialState().State;

        var error = Assert.Throws<ContractViolationError>(() =>
            machine.Transition(initial, new ErrorPlatformEvent("execution", new InvalidOperationException("offline"))));
        Assert.Equal("active", error.Assertion);
    }

    [Fact]
    public void A_delayed_transition_is_checked_with_the_timer_event()
    {
        var machine = Machine.Create<Balance>("delayed")
            .Context(() => new Balance(1))
            .Invariant("nonNegative", s => s.Context.Value >= 0)
            .Initial("waiting")
            .State("waiting", s => s.After(TimeSpan.FromSeconds(1), t => t.Assign(_ => new Balance(-1))))
            .Build();
        var initial = machine.GetInitialState().State;

        var error = Assert.Throws<ContractViolationError>(() =>
            machine.Transition(initial, new TimerEvent(Assert.Single(initial.Timers).Key)));
        Assert.Equal("xstate.timer", error.EventType);
    }

    [Fact]
    public void Invariants_run_in_declaration_order()
    {
        var calls = new List<string>();
        var machine = Machine.Create("ordered")
            .Invariant("b", _ => { calls.Add("b"); return true; })
            .Invariant("a", _ => { calls.Add("a"); return false; })
            .Build();

        Assert.Equal("a", Assert.Throws<ContractViolationError>(() => machine.GetInitialState()).Assertion);
        Assert.Equal(["b", "a"], calls);
        Assert.Equal(["b", "a"], machine.Invariants.Select(i => i.Name));
    }

    [Fact]
    public void Duplicate_names_and_postconditions_that_never_run_are_rejected()
    {
        Assert.Throws<InvalidOperationException>(() => Machine.Create("dup")
            .Invariant("valid", _ => true)
            .Invariant("valid", _ => true));

        Assert.Throws<InvalidOperationException>(() => Machine.Create("dup")
            .Root(r => r.On("go", t => t
                .Ensures("valid", (_, _, _) => true)
                .Ensures("valid", (_, _, _) => true))));

        var initial = Assert.Throws<InvalidOperationException>(() => Machine.Create("initial")
            .Initial(t => t.Target("a").Ensures("never", (_, _, _) => true))
            .State("a")
            .Build());
        Assert.Contains("never run", initial.Message);
    }

    [Fact]
    public void Default_transitions_and_routes_cannot_reject()
    {
        var initial = Assert.Throws<InvalidOperationException>(() => Machine.Create("initial")
            .Initial(t => t.Target("a").Reject(new NamedEvent("blocked")))
            .State("a")
            .Build());
        Assert.Contains("initial transition", initial.Message);

        var history = Assert.Throws<InvalidOperationException>(() => Machine.Create("history")
            .Initial("a")
            .State("a", a => a.History("hist", HistoryType.Shallow, configure: t => t.Target("x").Reject(new NamedEvent("blocked")))
                .Initial("x")
                .State("x"))
            .Build());
        Assert.Contains("history default", history.Message);

        var route = Assert.Throws<InvalidOperationException>(() => Machine.Create("route")
            .Initial("home")
            .State("home")
            .State("dashboard", s => s.Id("dashboard").Route(t => t.Reject(new NamedEvent("blocked"))))
            .Build());
        Assert.Contains("route", route.Message);
    }

    [Fact]
    public void A_route_checks_its_postconditions()
    {
        var machine = Machine.Create("route")
            .Initial("home")
            .State("home")
            .State("dashboard", s => s.Id("dashboard").Route(t => t.Ensures("valid", (_, _, _) => false)))
            .Build();

        var error = Assert.Throws<ContractViolationError>(
            () => machine.Transition(machine.GetInitialState().State, new RouteEvent("#dashboard")));
        Assert.Equal("valid", error.Assertion);
    }

    [Fact]
    public void Json_definitions_omit_contracts()
    {
        var machine = Machine.Create("contracts")
            .Invariant("alwaysValid", _ => true)
            .Initial("a")
            .State("a", s => s.On("go", t => t.Target("b").Ensures("valid", (_, _, _) => true)))
            .State("b")
            .Build();

        var json = MachineConfig.ToJson(machine).GetRawText();
        Assert.DoesNotContain("invariants", json);
        Assert.DoesNotContain("ensures", json);
        Assert.DoesNotContain("alwaysValid", json);
    }

    [Fact]
    public void Imported_json_definitions_reject_invariants()
    {
        var error = Assert.Throws<JsonException>(() => MachineConfig.FromJson("""
            { "initial": "ready", "states": { "ready": {} }, "invariants": { "valid": false } }
            """));
        Assert.Contains("invariants", error.Message);
    }
}
