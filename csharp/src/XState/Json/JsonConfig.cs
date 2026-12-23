using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace XState.Json;

/// <summary>JSON-shape helpers shared by the config reader (context-type independent).</summary>
internal static partial class JsonConfig
{
    /// <summary>Stand-in context for configs that declare none.</summary>
    internal static readonly JsonElement EmptyObject = JsonDocument.Parse("{}").RootElement.Clone();

    /// <summary>Placeholder logic used while collecting missing implementations before throwing.</summary>
    internal static readonly IActorLogic MissingActorLogic = new MissingActor();

    private sealed class MissingActor : IActorLogic
    {
        public (ISnapshot State, IReadOnlyList<Effect> Effects) GetInitialSnapshot(object? input) =>
            throw new InvalidOperationException("This actor source had no implementation at build time.");

        public (ISnapshot State, IReadOnlyList<Effect> Effects) Transition(ISnapshot state, MachineEvent evt) =>
            throw new InvalidOperationException("This actor source had no implementation at build time.");
    }

    /// <summary>Property lookup that treats non-objects and explicit nulls as "absent".</summary>
    internal static bool TryProp(JsonElement element, string name, out JsonElement value)
    {
        if (element.ValueKind is not JsonValueKind.Object ||
            !element.TryGetProperty(name, out value) ||
            value.ValueKind is JsonValueKind.Null)
        {
            value = default;
            return false;
        }

        return true;
    }

    internal static string? GetString(JsonElement element, string name) =>
        TryProp(element, name, out var value) && value.ValueKind is JsonValueKind.String
            ? value.GetString()
            : null;

    /// <summary>The reserved <c>@expr</c>/<c>@code</c> slots require an evaluator; this port has none.</summary>
    internal static void RejectExpression(JsonElement element, string path, string machineId)
    {
        if (element.ValueKind is JsonValueKind.Object &&
            (element.TryGetProperty("@expr", out _) || element.TryGetProperty("@code", out _)))
        {
            throw new NotSupportedException(
                $"Inline expressions (@expr/@code) at {path} in machine '{machineId}' are not supported; " +
                "provide a named implementation instead.");
        }
    }

    /// <summary><see cref="RejectExpression"/> applied to every object and array element below <paramref name="element"/>.</summary>
    internal static void RejectExpressionDeep(JsonElement element, string path, string machineId)
    {
        RejectExpression(element, path, machineId);

        switch (element.ValueKind)
        {
            case JsonValueKind.Object:
                foreach (var property in element.EnumerateObject())
                {
                    RejectExpressionDeep(property.Value, $"{path}.{property.Name}", machineId);
                }

                break;
            case JsonValueKind.Array:
                var index = 0;
                foreach (var item in element.EnumerateArray())
                {
                    RejectExpressionDeep(item, $"{path}[{index++}]", machineId);
                }

                break;
        }
    }

    /// <summary>
    /// Shallow-merges <paramref name="patch"/> into <paramref name="target"/>, mirroring the
    /// <c>Object.assign</c> that v6's <c>@xstate.assign</c> and transition <c>context</c> perform.
    /// Properties keep their order: existing ones are overwritten in place, new ones are appended.
    /// </summary>
    internal static JsonElement Merge(JsonElement target, JsonElement patch)
    {
        if (patch.ValueKind is not JsonValueKind.Object)
        {
            return patch;
        }

        var buffer = new System.IO.MemoryStream();
        using (var writer = new Utf8JsonWriter(buffer))
        {
            writer.WriteStartObject();

            var written = new HashSet<string>(StringComparer.Ordinal);
            if (target.ValueKind is JsonValueKind.Object)
            {
                foreach (var property in target.EnumerateObject())
                {
                    written.Add(property.Name);
                    writer.WritePropertyName(property.Name);
                    (patch.TryGetProperty(property.Name, out var replacement)
                        ? replacement
                        : property.Value).WriteTo(writer);
                }
            }

            foreach (var property in patch.EnumerateObject())
            {
                if (written.Add(property.Name))
                {
                    writer.WritePropertyName(property.Name);
                    property.Value.WriteTo(writer);
                }
            }

            writer.WriteEndObject();
        }

        using var document = JsonDocument.Parse(buffer.ToArray());
        return document.RootElement.Clone();
    }

    internal static bool TryDuration(JsonElement element, out TimeSpan value, bool allowShorthand = true)
    {
        if (element.ValueKind is JsonValueKind.Number && element.TryGetDouble(out var ms))
        {
            return TryMilliseconds(ms, out value);
        }

        if (element.ValueKind is JsonValueKind.String)
        {
            return TryDuration(element.GetString()!, out value, allowShorthand);
        }

        value = default;
        return false;
    }

    /// <summary>
    /// Mirrors delay.ts <c>parseDurationToMilliseconds</c>: plain ms, "500ms", "1.5s", ISO-8601,
    /// and, when <paramref name="allowShorthand"/> is set, compound shorthand such as "1h10m10s".
    /// </summary>
    internal static bool TryDuration(string text, out TimeSpan value, bool allowShorthand = true)
    {
        var trimmed = text.Trim();

        if (double.TryParse(trimmed, NumberStyles.Float, CultureInfo.InvariantCulture, out var plain))
        {
            return TryMilliseconds(plain, out value);
        }

        if (MillisecondsPattern().Match(trimmed) is { Success: true } ms)
        {
            return TryMilliseconds(double.Parse(ms.Groups[1].Value, CultureInfo.InvariantCulture), out value);
        }

        // v6 337d346: "s" and ".s" have no digits and are not durations.
        if (SecondsPattern().Match(trimmed) is { Success: true } seconds &&
            (seconds.Groups[1].Length > 0 || seconds.Groups[3].Length > 0))
        {
            var whole = seconds.Groups[1].Value is { Length: > 0 } w
                ? double.Parse(w, CultureInfo.InvariantCulture)
                : 0;
            var fraction = seconds.Groups[2].Value.Length > 0 && seconds.Groups[3].Value is { Length: > 0 } f
                ? int.Parse(f.PadRight(3, '0')[..3], CultureInfo.InvariantCulture)
                : 0;
            return TryMilliseconds(whole * 1000 + fraction, out value);
        }

        if (Iso8601Pattern().Match(trimmed) is { Success: true } iso)
        {
            if (!iso.Groups.Cast<Group>().Skip(1).Any(g => g.Success))
            {
                value = default;
                return false;
            }

            static double Part(Match match, string name) =>
                match.Groups[name].Success
                    ? double.Parse(match.Groups[name].Value.Replace(',', '.'), CultureInfo.InvariantCulture)
                    : 0;

            return TryMilliseconds(
                Part(iso, "weeks") * 7 * 24 * 60 * 60 * 1000 +
                Part(iso, "days") * 24 * 60 * 60 * 1000 +
                Part(iso, "hours") * 60 * 60 * 1000 +
                Part(iso, "minutes") * 60 * 1000 +
                Part(iso, "seconds") * 1000,
                out value);
        }

        value = default;
        return allowShorthand && TryShorthand(text, out value);
    }

    /// <summary>
    /// v6 fc8933c: units in descending order (h, m, s, ms), with a decimal only on the last part.
    /// The untrimmed text is matched, so surrounding whitespace is rejected.
    /// </summary>
    private static bool TryShorthand(string text, out TimeSpan value)
    {
        value = default;
        var previous = double.PositiveInfinity;
        var total = 0d;
        var index = 0;

        while (index < text.Length)
        {
            var match = ShorthandSegmentPattern().Match(text, index);
            if (!match.Success || match.Index != index)
            {
                return false;
            }

            var amount = match.Groups[1].Value;
            var multiplier = match.Groups[2].Value switch
            {
                "h" => 3_600_000d,
                "m" => 60_000d,
                "s" => 1_000d,
                _ => 1d
            };
            index += match.Length;

            if (multiplier >= previous || (amount.Contains('.') && index < text.Length))
            {
                return false;
            }

            total += double.Parse(amount, CultureInfo.InvariantCulture) * multiplier;
            previous = multiplier;
        }

        return !double.IsPositiveInfinity(previous) && TryMilliseconds(total, out value);
    }

    /// <summary>v6 returns <c>undefined</c> for a non-finite result; a TimeSpan also has a range.</summary>
    private static bool TryMilliseconds(double milliseconds, out TimeSpan value)
    {
        if (double.IsFinite(milliseconds) &&
            Math.Abs(milliseconds) < TimeSpan.MaxValue.TotalMilliseconds)
        {
            value = TimeSpan.FromMilliseconds(milliseconds);
            return true;
        }

        value = default;
        return false;
    }

    [GeneratedRegex(@"\G([0-9]+(?:\.[0-9]+)?|\.[0-9]+)(ms|h|m|s)", RegexOptions.CultureInvariant)]
    private static partial Regex ShorthandSegmentPattern();

    [GeneratedRegex(@"^(\d+)ms$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex MillisecondsPattern();

    [GeneratedRegex(@"^(\d*)(\.?)(\d*)s$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex SecondsPattern();

    [GeneratedRegex(
        @"^P(?:(?<weeks>\d+(?:[.,]\d+)?)W)?(?:(?<days>\d+(?:[.,]\d+)?)D)?(?:T(?:(?<hours>\d+(?:[.,]\d+)?)H)?(?:(?<minutes>\d+(?:[.,]\d+)?)M)?(?:(?<seconds>\d+(?:[.,]\d+)?)S)?)?$",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex Iso8601Pattern();
}
