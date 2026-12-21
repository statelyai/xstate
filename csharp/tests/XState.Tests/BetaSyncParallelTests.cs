using XState.Builder;
using Xunit;

namespace XState.Tests;

public sealed record Arm : MachineEvent;

public sealed record Cross : MachineEvent;

public sealed record Reset : MachineEvent;

public sealed record Restore : MachineEvent;

public sealed record Halt : MachineEvent;

/// <summary>
/// Parallel transition selection, cross-region domains, root targets and invoke input ordering,
/// synced with xstate v6 beta (<c>parallel.test.ts</c>, <c>rootTargetLifecycle.test.ts</c>,
/// <c>transition.test.ts</c>).
/// </summary>
public class BetaSyncParallelTests
{
    private sealed record Armed(bool Value);

    private sealed record Starts(int Count);

    private sealed record Consent(string Value);

    private static void RunEffects<T>(TransitionResult<T> result)
    {
        foreach (var effect in result.Effects.OfType<ActionEffect>())
        {
            effect.Exec();
        }
    }

    // --- Event selection per active leaf ---

    [Fact]
    public void A_parallel_ancestor_transition_is_selected_once_alongside_a_region_transition()
    {
        var log = new List<string>();
        var machine = Machine.Create("leaves")
            .Root(r => r.AsParallel()
                .On<Toggle>(t => t.Do(_ => log.Add("parent Toggle")))
                .Always(t => t.Do(_ => log.Add("parent always"))))
            .State("first")
            .State("second")
            .State("third", s => s.Initial("active").State("active", a => a
                .On<Toggle>(t => t.Do(_ => log.Add("child Toggle")))
                .Always(t => t.Do(_ => log.Add("child always")))))
            .Build();

        var initial = machine.GetInitialState();
        RunEffects(initial);
        Assert.Equal(["parent always", "child always"], log);

        log.Clear();
        RunEffects(machine.Transition(initial.State, new Toggle()));

        Assert.Equal(["parent Toggle", "child Toggle", "parent always", "child always"], log);
    }

    [Fact]
    public void A_targetless_region_handler_runs_when_a_parallel_ancestor_exits_the_parallel_state()
    {
        var log = new List<string>();
        var machine = Machine.Create("cancel")
            .Initial("active")
            .State("active", s => s.AsParallel()
                .On<Toggle>(t => t.Target("finished"))
                .State("first")
                .State("second", r => r.On<Toggle>(t => t.Do(_ => log.Add("second Toggle")))))
            .State("finished")
            .Build();

        var next = machine.Transition(machine.GetInitialState().State, new Toggle());
        RunEffects(next);

        Assert.Equal(["second Toggle"], log);
        Assert.True(next.State.Matches("finished"));
    }

    [Fact]
    public void A_forbidden_event_only_blocks_its_own_parallel_branch()
    {
        var machine = Machine.Create("forbidden")
            .Initial("active")
            .State("active", s => s.AsParallel()
                .On<Halt>(t => t.Target("halted"))
                .State("blocked", r => r.On<Halt>())
                .State("other"))
            .State("halted")
            .Build();

        var next = machine.Transition(machine.GetInitialState().State, new Halt());

        Assert.True(next.State.Matches("halted"));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void Conflicting_region_transitions_use_document_order_after_a_leaf_changes(bool always)
    {
        var machine = Machine.Create<Armed>("order")
            .Context(_ => new Armed(false))
            .Initial("active")
            .State("active", s => s.AsParallel()
                .State("first", f => f.Initial("idle")
                    .State("idle", i => i.On<Arm>(t => t.Target("armed").Assign(_ => new Armed(true))))
                    .State("armed", a => a
                        .On<Go>(t => t.Target("#order.firstWon"))
                        .Always(t => t.Guard(g => always && g.Context.Value).Target("#order.firstWon"))))
                .State("second", r => r
                    .On<Go>(t => t.Target("#order.secondWon"))
                    .Always(t => t.Guard(g => always && g.Context.Value).Target("#order.secondWon"))))
            .State("firstWon")
            .State("secondWon")
            .Build();

        var state = machine.Transition(machine.GetInitialState().State, new Arm()).State;
        if (!always)
        {
            state = machine.Transition(state, new Go()).State;
        }

        Assert.True(state.Matches("firstWon"));
    }

    [Fact]
    public void A_descendant_transition_is_preferred_when_the_parallel_ancestor_would_exit_its_region()
    {
        var machine = Machine.Create("prefer")
            .Initial("active")
            .State("active", s => s.AsParallel()
                .On<Toggle>(t => t.Target("finished"))
                .State("first")
                .State("second", r => r.Initial("idle")
                    .State("idle", i => i.On<Toggle>(t => t.Target("running")))
                    .State("running")))
            .State("finished")
            .Build();

        var next = machine.Transition(machine.GetInitialState().State, new Toggle());

        Assert.True(next.State.Matches("active.second.running"));
        Assert.True(next.State.Matches("active.first"));
    }

    // --- Cross-region transitions ---

    [Fact]
    public void A_cross_region_transition_reenters_a_nested_parallel_state()
    {
        var log = new List<string>();
        var machine = Machine.Create("nested")
            .Initial("a")
            .State("a", s => s.AsParallel()
                .Entry(_ => log.Add("enter a")).Exit(_ => log.Add("exit a"))
                .State("Operation", o => o.Initial("Waiting")
                    .Entry(_ => log.Add("enter Operation")).Exit(_ => log.Add("exit Operation"))
                    .State("Waiting", w => w
                        .Entry(_ => log.Add("enter Waiting")).Exit(_ => log.Add("exit Waiting"))
                        .On<Go>(t => t.Target("#nested.a.Mode.Demo")))
                    .State("Fetching"))
                .State("Mode", m => m.Initial("Normal")
                    .Entry(_ => log.Add("enter Mode")).Exit(_ => log.Add("exit Mode"))
                    .State("Normal", n => n.Exit(_ => log.Add("exit Normal")))
                    .State("Demo", d => d.Entry(_ => log.Add("enter Demo")))))
            .Build();

        var initial = machine.GetInitialState();
        RunEffects(initial);
        log.Clear();
        RunEffects(machine.Transition(initial.State, new Go()));

        Assert.Equal(
            [
                "exit Normal", "exit Mode", "exit Waiting", "exit Operation", "exit a",
                "enter a", "enter Operation", "enter Waiting", "enter Mode", "enter Demo"
            ],
            log);
    }

    [Fact]
    public void A_cross_region_transition_restarts_untargeted_regions()
    {
        var machine = Machine.Create("restart")
            .Initial("active")
            .State("active", s => s.AsParallel()
                .State("left", l => l.Initial("a")
                    .State("a", a => a.On<Arm>(t => t.Target("b")))
                    .State("b", b => b.On<Cross>(t => t.Target("#restart.active.right.y"))))
                .State("right", r => r.Initial("x").State("x").State("y")))
            .Build();

        var armed = machine.Transition(machine.GetInitialState().State, new Arm()).State;
        var next = machine.Transition(armed, new Cross()).State;

        Assert.True(next.Matches("active.left.a"));
        Assert.True(next.Matches("active.right.y"));
    }

    [Fact]
    public void A_cross_region_restart_runs_the_region_initial_content()
    {
        var log = new List<string>();
        var inputs = new List<object?>();
        var machine = Machine.Create("restart")
            .Initial("active")
            .State("active", s => s.AsParallel()
                .State("left", l => l
                    .Initial(t => t.Target("a").Input("fresh").Do(_ => log.Add("left initial")))
                    .State("a", a => a.Entry(e => inputs.Add(e.Input)).On<Arm>(t => t.Target("b")))
                    .State("b", b => b.On<Cross>(t => t.Target("#restart.active.right.y"))))
                .State("right", r => r.Initial("x").State("x").State("y")))
            .Build();

        var initial = machine.GetInitialState();
        RunEffects(initial);
        var armed = machine.Transition(initial.State, new Arm());
        RunEffects(armed);
        var next = machine.Transition(armed.State, new Cross());
        RunEffects(next);

        Assert.True(next.State.Matches("active.left.a"));
        Assert.Equal(["left initial", "left initial"], log);
        Assert.Equal(["fresh", "fresh"], inputs);
    }

    [Fact]
    public void Targeting_the_source_region_root_preserves_sibling_regions()
    {
        var machine = Machine.Create("local")
            .Root(r => r.AsParallel())
            .State("left", l => l.Initial("a")
                .State("a", a => a.On<Arm>(t => t.Target("b")))
                .State("b", b => b.On<Reset>(t => t.Target("#local.left"))))
            .State("right", r => r.Initial("x")
                .State("x", x => x.On<Arm>(t => t.Target("y")))
                .State("y"))
            .Build();

        var armed = machine.Transition(machine.GetInitialState().State, new Arm()).State;
        var next = machine.Transition(armed, new Reset()).State;

        Assert.True(next.Matches("left.a"));
        Assert.True(next.Matches("right.y"));
    }

    [Fact]
    public void A_cross_region_history_target_enters_only_the_history_it_records()
    {
        var log = new List<string>();
        var machine = Machine.Create("history")
            .Root(r => r.AsParallel())
            .State("left", l => l.On<Restore>(t => t.Target("#history.right.hist")))
            .State("right", r => r.Initial("first")
                .State("first", f => f
                    .Entry(_ => log.Add("enter first"))
                    .Initial("leaf")
                    .State("leaf")
                    .On<Go>(t => t.Target("#history.right.second")))
                .State("second")
                .History("hist", HistoryType.Deep, "first.leaf"))
            .Build();

        var advanced = machine.Transition(machine.GetInitialState().State, new Go()).State;
        var next = machine.Transition(advanced, new Restore());
        RunEffects(next);

        Assert.True(next.State.Matches("right.second"));
        Assert.Empty(log);
    }

    // --- Root targets ---

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void A_root_target_from_a_descendant_pairs_root_lifecycle_effects(bool reenter)
    {
        var log = new List<string>();
        var machine = Machine.Create("root")
            .Root(r => r.Entry(_ => log.Add("entry root")).Exit(_ => log.Add("exit root")))
            .Initial("child")
            .State("child", c => c
                .Entry(_ => log.Add("entry child")).Exit(_ => log.Add("exit child"))
                .On<Go>(t =>
                {
                    t.Target("#root");
                    if (reenter)
                    {
                        t.Reenter();
                    }
                }))
            .Build();

        var initial = machine.GetInitialState();
        RunEffects(initial);
        log.Clear();
        var next = machine.Transition(initial.State, new Go());
        RunEffects(next);

        Assert.True(next.State.Matches("child"));
        Assert.Equal(
            reenter
                ? ["exit child", "exit root", "entry root", "entry child"]
                : ["exit child", "entry child"],
            log);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void A_root_target_restarts_root_invocations_only_with_reenter(bool reenter)
    {
        var machine = Machine.Create("root")
            .Root(r => r.Invoke(new WaiterLogic(), id: "service"))
            .Initial("child")
            .State("child", c => c.On<Go>(t =>
            {
                t.Target("#root");
                if (reenter)
                {
                    t.Reenter();
                }
            }))
            .Build();

        var next = machine.Transition(machine.GetInitialState().State, new Go());

        Assert.Equal(reenter ? 1 : 0, next.Effects.OfType<StopChildEffect>().Count());
        Assert.Equal(reenter ? 1 : 0, next.Effects.OfType<SpawnEffect>().Count());
        Assert.Equal("service", Assert.Single(next.State.Children).Id);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void A_non_root_ancestor_targeted_by_its_child_is_reentered(bool reenter)
    {
        var log = new List<string>();
        var machine = Machine.Create("ancestor")
            .Initial("parent")
            .State("parent", p => p
                .Entry(_ => log.Add("entry parent")).Exit(_ => log.Add("exit parent"))
                .Initial("child")
                .State("child", c => c.On<Go>(t =>
                {
                    t.Target("#ancestor.parent");
                    if (reenter)
                    {
                        t.Reenter();
                    }
                })))
            .Build();

        var initial = machine.GetInitialState();
        RunEffects(initial);
        log.Clear();
        var next = machine.Transition(initial.State, new Go());
        RunEffects(next);

        Assert.Equal(["exit parent", "entry parent"], log);
        Assert.True(next.State.Matches("parent.child"));
    }

    [Fact]
    public void A_root_target_reapplies_the_root_initial_input_to_the_reset_child()
    {
        var inputs = new List<object?>();
        var machine = Machine.Create("root")
            .Initial(t => t.Target("child").Input("u1"))
            .State("child", c => c
                .Entry(a => inputs.Add(a.Input))
                .Invoke(new WaiterLogic(), id: "worker", input: a => a.Input)
                .On<Go>(t => t.Target("#root")))
            .Build();

        var initial = machine.GetInitialState();
        RunEffects(initial);
        var next = machine.Transition(initial.State, new Go());
        RunEffects(next);

        Assert.Equal(["u1", "u1"], inputs);
        Assert.Equal("u1", Assert.Single(next.Effects.OfType<SpawnEffect>()).Input);
        Assert.True(next.State.Matches("child"));
    }

    [Fact]
    public void Root_initial_content_runs_only_when_the_transition_selects_it()
    {
        var log = new List<string>();
        var machine = Machine.Create<Starts>("root")
            .Context(_ => new Starts(0))
            .Initial(t => t.Target("child").Assign(a => new Starts(a.Context.Count + 1)))
            .State("child", c => c
                .Entry(_ => log.Add("entry child"))
                .On<Reset>(t => t.Target("#root"))
                .On<Restore>(t => t.Target("#root.hist")))
            .Root(r => r.History("hist", HistoryType.Shallow, "other"))
            .State("other")
            .Build();

        var initial = machine.GetInitialState().State;

        var restored = machine.Transition(initial, new Restore()).State;
        Assert.True(restored.Matches("other"));
        Assert.Equal(1, restored.Context.Count);

        var reset = machine.Transition(initial, new Reset());
        RunEffects(reset);
        Assert.True(reset.State.Matches("child"));
        Assert.Equal(2, reset.State.Context.Count);
        Assert.Equal(["entry child"], log);
    }

    // --- Invoke input ---

    [Fact]
    public void An_aborted_invoke_keeps_the_start_of_a_replacement_spawned_by_entry()
    {
        var machine = Machine.Create("replace")
            .Root(r => r
                .Entry(new StopChildAction<Unit>(_ => "worker"))
                .Entry(new SpawnAction<Unit>(new WaiterLogic(), Id: "worker"))
                .Invoke(new WaiterLogic(), id: "worker", input: _ => throw new SpawnAbortedException()))
            .Build();

        var (state, effects) = machine.GetInitialState();

        var child = Assert.Single(state.Children);
        var spawn = Assert.Single(effects.OfType<SpawnEffect>());
        Assert.Equal(child.Incarnation, spawn.Incarnation);
        Assert.Equal("worker", Assert.Single(effects.OfType<StartEffect>()).Id);
    }

    [Fact]
    public void Invoke_input_sees_the_entry_context_update()
    {
        var machine = Machine.Create<Consent>("consent")
            .Context(_ => new Consent("unset"))
            .Initial("loading")
            .State("loading", s => s
                .EntryAssign(_ => new Consent("patched"))
                .Entry(_ => { })
                .Invoke(new WaiterLogic(), id: "child", input: a => a.Context.Value))
            .Build();

        var initial = machine.GetInitialState();
        var effects = initial.Effects.ToList();
        var spawn = Assert.Single(effects.OfType<SpawnEffect>());

        Assert.Equal("patched", spawn.Input);
        // The child is still spawned before the entry actions, so they can address it.
        Assert.True(effects.IndexOf(spawn) < effects.FindIndex(e => e is ActionEffect));
    }
}
