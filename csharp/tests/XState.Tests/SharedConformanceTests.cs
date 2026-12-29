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
        ["done-state-output"] = "JSON `matches` (selecting a transition by event payload) is not imported",
        ["nested-parallel-done"] = "JSON `matches` (selecting a transition by event payload) is not imported",
        ["matches-on-type"] = "JSON `matches` (selecting a transition by event payload) is not imported",
        ["fork"] = "fork and join states are not implemented",
        ["choice"] = "a JSON `choice` state is not imported; choice states exist only in the builder",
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
        var events = cases[index]!["events"]!.AsArray().Select(e => e!.GetValue<string>()).ToArray();
        var recorded = expected["cases"]![index]!;
        Assert.Equal(name, recorded["name"]!.GetValue<string>());
        var steps = recorded["steps"]!.AsObject();
        var depth = expected["depth"]!.GetValue<int>();

        var failures = new List<string>();
        var checkedSteps = 0;
        try
        {
            var machine = MachineConfig.FromJson(definition.ToJsonString());

            void Visit(State<JsonElement> state, List<string> prefix)
            {
                var key = string.Join(",", prefix);
                var actual = Record(state);
                checkedSteps++;
                if (!JsonNode.DeepEquals(actual, steps[key]))
                {
                    failures.Add($"after [{key}]\n  expected {steps[key]!.ToJsonString()}\n  actual   {actual.ToJsonString()}");
                    return;
                }

                if (prefix.Count == depth)
                {
                    return;
                }

                foreach (var type in events)
                {
                    prefix.Add(type);
                    try
                    {
                        Visit(machine.Transition(state, new NamedEvent(type)).State, prefix);
                    }
                    catch (Exception error) when (error is not Xunit.Sdk.XunitException)
                    {
                        failures.Add($"after [{string.Join(",", prefix)}]: {error.GetType().Name}: {error.Message}");
                    }

                    prefix.RemoveAt(prefix.Count - 1);
                }
            }

            Visit(machine.GetInitialState().State, []);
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

    private static JsonNode Record(State<JsonElement> state) => new JsonObject
    {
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
