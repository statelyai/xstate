namespace XState.Builder;

/// <summary>
/// Sets up the join states of a machine (xstate v6 <c>joins.ts</c>). Each region that leads to a
/// join gets a waiting state with the join's key, and the transitions into the join lead there
/// instead. The parallel state gets an eventless transition to the join's target that applies
/// once every one of those regions waits.
/// </summary>
internal static class JoinResolver
{
    /// <summary>
    /// The distance between the orders of two states as written, which leaves room for a
    /// region's waiting states right after the region and before its first child.
    /// </summary>
    internal const int OrderStep = 1 << 8;

    internal static void FormatJoins<TContext>(
        StateMachine<TContext> machine,
        IReadOnlyList<StateNode<TContext>> nodes)
    {
        var joins = nodes.Where(node => node.IsJoin).ToList();
        if (joins.Count == 0)
        {
            return;
        }

        machine.HasJoins = true;
        var incoming = joins.ToDictionary(join => join, _ => new List<StateNode<TContext>>());
        var outgoing = joins.ToDictionary(
            join => join,
            join => MachineResolver.ResolveTarget(machine, join, join.JoinTarget!));
        var edges = new List<TransitionDefinition<TContext>>();

        void Lead(StateNode<TContext> join, StateNode<TContext> source)
        {
            if (source.Type is StateNodeType.Final)
            {
                throw Invalid(join, $"the final state '#{source.Id}' cannot take a transition. Target the join from the `onDone` of its parent.");
            }

            var region = RegionOf(source, join)
                ?? throw Invalid(join, $"'#{source.Id}' is not in a region of a parallel state beside the join.");
            if (!incoming[join].Contains(region))
            {
                incoming[join].Add(region);
            }
        }

        foreach (var node in nodes)
        {
            var start = node.InitialTransition ?? node.HistoryDefault;
            if (!node.IsJoin && start is not null && start.Targets.Any(target => target.IsJoin))
            {
                throw new InvalidOperationException(
                    $"State '#{node.Id}' cannot use a join as its {(node.Type is StateNodeType.History ? "default" : "initial")} target.");
            }

            foreach (var transition in TransitionsOf(node))
            {
                var join = transition.Targets.FirstOrDefault(target => target.IsJoin);
                if (join is null)
                {
                    continue;
                }

                if (transition.Targets.Count > 1)
                {
                    throw Invalid(join, "a transition to a join cannot have other targets.");
                }

                if (node.IsChoiceList)
                {
                    throw Invalid(join, $"the choice '#{node.Id}' cannot lead to it. Lead to a state that leads to the join instead.");
                }

                Lead(join, node);
                edges.Add(transition);
            }
        }

        foreach (var (join, target) in outgoing)
        {
            if (target.IsJoin)
            {
                Lead(target, join);
            }
        }

        foreach (var join in joins)
        {
            var regions = incoming[join].OrderBy(region => region.Order).ToList();
            var owner = regions.FirstOrDefault()?.Parent;
            if (owner is null || regions.Count < 2)
            {
                throw Invalid(join, "at least two regions must lead to it.");
            }

            var waiting = new List<(StateNode<TContext> Region, StateNode<TContext> Waiting)>();
            foreach (var region in regions)
            {
                if (!ReferenceEquals(region.Parent, owner))
                {
                    throw Invalid(join, "its regions must belong to the same parallel state.");
                }

                if (region.Type is not StateNodeType.Compound)
                {
                    throw Invalid(join, $"region '#{region.Id}' must have child states, so that it can wait at the join.");
                }

                if (region.Children.Any(child => child.Key == join.Key))
                {
                    throw Invalid(join, $"region '#{region.Id}' already has a child state '{join.Key}'. Rename the join or the child state.");
                }

                var waits = region.Children.Count(child => child.WaitingFor is not null);
                if (waits + 1 >= OrderStep)
                {
                    throw Invalid(join, $"region '#{region.Id}' leads to too many joins.");
                }

                var node = new StateNode<TContext>
                {
                    Key = join.Key,
                    Id = $"{region.Id}.{join.Key}",
                    Type = StateNodeType.Atomic,
                    // After the region and before its first child.
                    Order = region.Order + waits + 1,
                    Parent = region,
                    Description = join.Description,
                    WaitingFor = join,
                };
                region.Children = [.. region.Children, node];
                machine.RegisterNodes(node);
                waiting.Add((region, node));
            }

            join.JoinRegions = waiting;
        }

        foreach (var transition in edges)
        {
            transition.Targets = [WaitingState(transition.Source, transition.Targets[0])];
        }

        // In reverse, since each is placed first: a join that can be taken comes before the
        // parallel state's own eventless transitions, and joins keep their document order.
        foreach (var join in Enumerable.Reverse(joins))
        {
            var owner = join.JoinRegions[0].Region.Parent!;
            var target = outgoing[join];
            var resolved = target.IsJoin ? WaitingState(owner, target) : target;
            var transition = new TransitionDefinition<TContext>
            {
                Source = owner,
                Event = null,
                Targets = [resolved],
                TargetIds = [join.JoinTarget!],
                // Without `reenter`, a target inside the parallel state would not leave it.
                Reenter = ReferenceEquals(resolved, owner) || IsUnder(resolved, owner),
                Description = join.Description,
                Meta = join.Meta,
                Join = join,
            };
            owner.Always = [transition, .. owner.Always];
        }
    }

    /// <summary>The ancestor of <paramref name="source"/> that is a region of a parallel state beside the join.</summary>
    internal static StateNode<TContext>? RegionOf<TContext>(StateNode<TContext> source, StateNode<TContext> join)
    {
        for (var node = source; node is not null; node = node.Parent)
        {
            if (node.Parent is { Type: StateNodeType.Parallel } parallel && ReferenceEquals(parallel.Parent, join.Parent))
            {
                return node;
            }
        }

        return null;
    }

    /// <summary>The state where the region of <paramref name="source"/> waits at the join.</summary>
    internal static StateNode<TContext> WaitingState<TContext>(StateNode<TContext> source, StateNode<TContext> join)
    {
        var region = RegionOf(source, join);
        foreach (var (candidate, waiting) in join.JoinRegions)
        {
            if (ReferenceEquals(candidate, region))
            {
                return waiting;
            }
        }

        throw Invalid(join, $"'#{source.Id}' cannot lead to it. Only a transition object in one of its regions can.");
    }

    internal static InvalidOperationException Invalid<TContext>(StateNode<TContext> join, string reason) =>
        new($"Invalid join '#{join.Id}': {reason}");

    private static bool IsUnder<TContext>(StateNode<TContext> node, StateNode<TContext> ancestor)
    {
        for (var parent = node.Parent; parent is not null; parent = parent.Parent)
        {
            if (ReferenceEquals(parent, ancestor))
            {
                return true;
            }
        }

        return false;
    }

    private static IEnumerable<TransitionDefinition<TContext>> TransitionsOf<TContext>(StateNode<TContext> node) =>
        node.Transitions
            .Concat(node.Always)
            .Concat(node.After.Select(after => after.Transition))
            .Concat(node.OnTimeout)
            .Concat(node.Invokes.SelectMany(invoke => invoke.OnDone
                .Concat(invoke.OnError)
                .Concat(invoke.OnTimeout)
                .Concat(invoke.OnSnapshot)
                .Concat(invoke.OnRejection)))
            .Distinct();
}
