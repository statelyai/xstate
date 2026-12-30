using System.Collections.Immutable;
using System.Text.Json;
using System.Text.Json.Nodes;
using XState.Json;
using Xunit;

namespace XState.Tests;

/// <summary>
/// The tests every implementation of XState runs, from the <c>conformance/</c> folder at the
/// repository root (see <c>conformance/README.md</c> and <c>IMPLEMENTATIONS.md</c>).
/// Nothing here is specific to C#: the machines, the events and the expected results are
/// shared files, and the expected results come from the JavaScript package.
/// </summary>
public class SharedConformanceTests
{
    /// <summary>
    /// Shared reference cases where C# does not yet match JavaScript, each with the reason.
    /// A case listed here that starts matching fails the suite, so the list cannot go stale.
    /// </summary>
    private static readonly Dictionary<string, string> KnownDifferences = new(StringComparer.Ordinal)
    {
        ["fork"] = "fork and join states are not implemented",
    };

    private static readonly string Root = FindConformance();

    private static string FindConformance()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            var candidate = Path.Combine(dir.FullName, "conformance");
            if (File.Exists(Path.Combine(candidate, "reference", "cases.json")))
            {
                return candidate;
            }
        }

        throw new DirectoryNotFoundException(
            "The shared `conformance` folder was not found above " + AppContext.BaseDirectory);
    }

    private static JsonNode Read(params string[] path) =>
        JsonNode.Parse(File.ReadAllText(Path.Combine([Root, .. path])))!;

    // ----------------------------------------------------------------------
    // Level 1: transition tables
    // ----------------------------------------------------------------------

    private static string[] TableFiles() =>
        [.. Directory.GetFiles(Path.Combine(Root, "tables"), "*.json")
            .Select(file => Path.GetFileName(file))
            .Order(StringComparer.Ordinal)];

    public static TheoryData<string> Tables() => [.. TableFiles()];

    [Fact]
    public void The_shared_tables_have_110_rows()
    {
        var rows = TableFiles().Sum(file => Read("tables", file)["cases"]!.AsArray().Count);
        Assert.Equal(110, rows);
    }

    [Theory]
    [MemberData(nameof(Tables))]
    public void Transition_table(string file)
    {
        var table = Read("tables", file);
        var machine = MachineConfig.FromJson(table["machine"]!.ToJsonString());
        var initial = machine.GetInitialState().State;
        var failures = new List<string>();

        foreach (var row in table["cases"]!.AsArray())
        {
            var source = row![0]!.GetValue<string>();
            var events = row[2]!.GetValue<string>();
            var expected = row[3]!;

            var configuration = new List<string> { machine.Root.Id };
            Activate(machine.Root, row[1]!, configuration);
            var state = initial with { Configuration = configuration };

            foreach (var type in events.Split(','))
            {
                state = machine.Transition(state, new NamedEvent(type.Trim())).State;
            }

            var ok = expected is JsonValue path
                ? state.Matches(path.GetValue<string>())
                : JsonNode.DeepEquals(ValueOf(state), expected);
            if (!ok)
            {
                failures.Add($"{source} + [{events}]: expected {expected.ToJsonString()}, got {ValueOf(state).ToJsonString()}");
            }
        }

        Assert.True(failures.Count == 0, $"{file}:\n{string.Join("\n", failures)}");
    }

    /// <summary>Adds the states a complete state value names, in document order.</summary>
    private static void Activate(StateNode<JsonElement> node, JsonNode value, List<string> configuration)
    {
        StateNode<JsonElement> Child(string key) =>
            node.Children.FirstOrDefault(c => c.Key == key)
            ?? throw new InvalidOperationException($"State '{node.Id}' has no child '{key}'.");

        if (value is JsonValue leaf)
        {
            configuration.Add(Child(leaf.GetValue<string>()).Id);
            return;
        }

        var regions = value.AsObject();
        foreach (var child in node.Children.Where(c => regions.ContainsKey(c.Key)))
        {
            configuration.Add(child.Id);
            Activate(child, regions[child.Key]!, configuration);
        }
    }

    // ----------------------------------------------------------------------
    // Level 2: the same JSON, compared step by step with JavaScript
    // ----------------------------------------------------------------------

    private static string[] ReferenceNames() =>
        [.. Read("reference", "cases.json").AsArray().Select(item => item!["name"]!.GetValue<string>())];

    public static TheoryData<string> ReferenceCases() => [.. ReferenceNames()];

    [Fact]
    public void Every_known_difference_names_a_shared_case()
    {
        var names = ReferenceNames().ToHashSet(StringComparer.Ordinal);
        Assert.All(KnownDifferences.Keys, name => Assert.Contains(name, names));
        Assert.Equal(
            names.Count,
            Read("reference", "expected.json")["cases"]!.AsArray().Count);
    }

    [Theory]
    [MemberData(nameof(ReferenceCases))]
    public void Matches_the_javascript_reference(string name)
    {
        var cases = Read("reference", "cases.json").AsArray();
        var expected = Read("reference", "expected.json");
        var index = cases.Select((item, i) => (item, i)).First(pair => pair.item!["name"]!.GetValue<string>() == name).i;
        var definition = cases[index]!["definition"]!;
        var events = cases[index]!["events"]!.AsArray();
        var recorded = expected["cases"]![index]!;
        Assert.Equal(name, recorded["name"]!.GetValue<string>());
        var steps = recorded["steps"]!.AsObject();
        var depth = expected["depth"]!.GetValue<int>();

        var failures = new List<string>();
        var checkedSteps = 0;
        try
        {
            var machine = MachineConfig.FromJson(definition.ToJsonString(), Sources(cases[index]!));

            void Visit(TransitionResult<JsonElement> result, List<string> prefix, Host host)
            {
                var state = result.State;
                var key = string.Join(",", prefix);
                var actual = Record(state, result.Effects);
                checkedSteps++;
                if (!JsonNode.DeepEquals(actual, steps[key]))
                {
                    failures.Add($"after [{key}]\n  expected {steps[key]?.ToJsonString()}\n  actual   {actual.ToJsonString()}");
                    return;
                }

                host = host.Follow(result.Effects);

                if (prefix.Count == depth)
                {
                    return;
                }

                foreach (var entry in events)
                {
                    if (host.Step(entry!) is not var (label, evt, next))
                    {
                        continue;
                    }

                    prefix.Add(label);
                    try
                    {
                        Visit(machine.Transition(state, evt), prefix, next);
                    }
                    catch (Exception error) when (error is not Xunit.Sdk.XunitException)
                    {
                        failures.Add($"after [{string.Join(",", prefix)}]: {error.GetType().Name}: {error.Message}");
                    }

                    prefix.RemoveAt(prefix.Count - 1);
                }
            }

            Visit(machine.GetInitialState(), [], new Host([], []));
        }
        catch (Exception error) when (error is not Xunit.Sdk.XunitException)
        {
            failures.Add($"{error.GetType().Name}: {error.Message}");
        }

        if (KnownDifferences.TryGetValue(name, out var reason))
        {
            Assert.True(
                failures.Count > 0,
                $"'{name}' now matches {expected["reference"]}. Remove it from KnownDifferences ({reason}).");
            return;
        }

        Assert.True(
            failures.Count == 0,
            $"'{name}': {failures.Count} difference(s) from {expected["reference"]}:\n{string.Join("\n", failures.Take(5))}");
        Assert.Equal(steps.Count, checkedSteps);
    }

    /// <summary>
    /// What a walk knows besides the snapshot: the timers that were set and not cancelled, and
    /// the children that are running.
    /// </summary>
    private sealed record Host(
        ImmutableList<(string Key, long Delay, MachineEvent Event)> Timers,
        ImmutableList<string> Children)
    {
        public Host Follow(IEnumerable<Effect> effects)
        {
            var (timers, children) = (Timers, Children);
            foreach (var effect in effects)
            {
                switch (effect)
                {
                    case RaiseEffect raise:
                        var key = TimerKey.For(raise.Id, raise.Seq, raise.Event).Serialize();
                        timers = timers.RemoveAll(timer => timer.Key == key)
                            .Add((key, (long)raise.Delay.TotalMilliseconds, raise.Event));
                        break;
                    case CancelEffect cancel:
                        var cancelled = cancel.Key.Serialize();
                        timers = timers.RemoveAll(timer => timer.Key == cancelled);
                        break;
                    case StartEffect start:
                        children = children.Add(start.Id);
                        break;
                    case StopChildEffect stop:
                        children = children.Remove(stop.ChildId);
                        break;
                }
            }

            return new Host(timers, children);
        }

        /// <summary>
        /// The name of a step, its event and the host after it, or null for a step that cannot
        /// happen: no timer is set, or the child is not running.
        /// </summary>
        public (string Label, MachineEvent Event, Host Next)? Step(JsonNode entry)
        {
            if (entry is JsonValue value)
            {
                var type = value.GetValue<string>();
                if (type != "@timer")
                {
                    return (type, new NamedEvent(type), this);
                }

                if (Timers.IsEmpty)
                {
                    return null;
                }

                // The first of the timers with the shortest delay.
                var first = Timers.MinBy(timer => timer.Delay);
                return ("@timer", first.Event, this with { Timers = Timers.Remove(first) });
            }

            var kind = entry["done"] is not null ? "done" : entry["error"] is not null ? "error" : null;
            if (kind is null)
            {
                var data = JsonSerializer.SerializeToElement(entry);
                return (entry["type"]!.GetValue<string>(), new NamedEvent(entry["type"]!.GetValue<string>(), data), this);
            }

            var id = entry[kind]!.GetValue<string>();
            if (!Children.Contains(id))
            {
                return null;
            }

            MachineEvent evt = kind == "done"
                ? new DoneActorEvent(id, entry["output"] is { } output ? JsonSerializer.SerializeToElement(output) : null)
                : new ErrorActorEvent(id, new InvalidOperationException(entry["data"]?.ToString()));
            return ($"@{kind}:{id}", evt, this with { Children = Children.Remove(id) });
        }
    }

    /// <summary>
    /// The names a case lists under <c>sources</c> do nothing: only the request to run them is
    /// compared.
    /// </summary>
    private static MachineImplementations<JsonElement> Sources(JsonNode item)
    {
        var implementations = new MachineImplementations<JsonElement>();
        foreach (var name in item["sources"]?["actions"]?.AsArray() ?? [])
        {
            implementations.Action(name!.GetValue<string>(), _ => { });
        }

        foreach (var name in item["sources"]?["actors"]?.AsArray() ?? [])
        {
            implementations.ActorLogic(
                name!.GetValue<string>(),
                MachineConfig.FromJson("""{ "initial": "idle", "states": { "idle": {} } }"""));
        }

        return implementations;
    }

    /// <summary>An id is the machine's own only if the definition gave it.</summary>
    private static JsonNode? Named(string? id) =>
        id is null || id.StartsWith("xstate.", StringComparison.Ordinal) ? null : id;

    private static JsonNode? EventJson(MachineEvent evt) => evt switch
    {
        NamedEvent { Data: JsonElement data } when data.ValueKind is JsonValueKind.Object =>
            JsonSerializer.SerializeToNode(data),
        RejectionEvent rejection => new JsonObject
        {
            ["type"] = rejection.Type,
            ["event"] = EventJson(rejection.Event),
            ["rejections"] = new JsonArray([.. rejection.Rejections.Select(group => (JsonNode)new JsonObject
            {
                ["source"] = group.Source,
                ["reasons"] = new JsonArray([.. group.Reasons.Select(EventJson)]),
            })]),
        },
        _ => new JsonObject { ["type"] = evt.Type },
    };

    /// <summary>
    /// One effect in the shared form of <c>conformance/README.md</c>, or null for an effect the
    /// shared form leaves out.
    /// </summary>
    private static JsonNode? Describe(Effect effect) => effect switch
    {
        ActionEffect action => new JsonObject
        {
            ["type"] = "action",
            ["name"] = action.Type,
            ["params"] = action.Params is null ? null : JsonSerializer.SerializeToNode(action.Params),
        },
        EmitEffect emit => new JsonObject { ["type"] = "emit", ["event"] = EventJson(emit.Event) },
        // A raise without a delay is handled inside the step and is not an effect to compare.
        RaiseEffect raise => new JsonObject
        {
            ["type"] = "schedule",
            ["delay"] = (long)raise.Delay.TotalMilliseconds,
            ["id"] = Named(raise.Id),
        },
        CancelEffect cancel => new JsonObject
        {
            ["type"] = "cancel",
            ["id"] = Named((cancel.Key as TimerKey.ById)?.Id),
        },
        // A child is created (spawn) and started later in the same step. The start is shared.
        StartEffect start => new JsonObject { ["type"] = "start", ["id"] = start.Id },
        StopChildEffect stop => new JsonObject { ["type"] = "stop", ["id"] = stop.ChildId },
        // Hosts use these; JavaScript reports the same facts through the snapshot instead.
        SpawnEffect or TerminateEffect or DeadLetterEffect => null,
        _ => throw new InvalidOperationException($"No shared form for the effect {effect.Kind}."),
    };

    private static JsonNode Record(State<JsonElement> state, IEnumerable<Effect> effects) => new JsonObject
    {
        ["effects"] = new JsonArray([.. effects.Select(Describe).Where(node => node is not null)]),
        ["value"] = ValueOf(state),
        ["context"] = state.Context.ValueKind == JsonValueKind.Undefined
            ? new JsonObject()
            : JsonSerializer.SerializeToNode(state.Context),
        ["status"] = state.Status.ToString().ToLowerInvariant(),
        ["output"] = state.Output is null ? null : JsonSerializer.SerializeToNode(state.Output),
        ["tags"] = new JsonArray([.. state.Tags.Order(StringComparer.Ordinal).Select(tag => (JsonNode)tag)]),
    };

    private static JsonNode ValueOf(State<JsonElement> state) => JsonSerializer.SerializeToNode(state.Value)!;
}
