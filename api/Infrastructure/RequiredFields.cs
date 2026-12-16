using System.Collections;
using System.Collections.Concurrent;
using System.Reflection;
using Fcms.Api.Common;

namespace Fcms.Api.Infrastructure;

/// <summary>
/// A request that leaves out a field its record declares non-nullable is
/// refused with 400, naming the field.
///
/// System.Text.Json fills a missing string or list with null whatever the
/// record says, so `"employeeNo"` left out of a body reached
/// `req.EmployeeNo.Trim()` and came back as a 500 with a trace id -- eleven
/// write endpoints did that (audit of 16 Dec 2026, item 10). One filter on
/// every endpoint, driven by the records' own nullable annotations, so a new
/// endpoint is covered without anyone remembering to.
///
/// Only references are judged: a value type has no "missing" (Guid.Empty
/// means "no attendant" on a credit sale), and an empty string is sent, so
/// it still reaches the service's own check and its own wording.
/// </summary>
public static class RequiredFields
{
    private sealed record Spec(PropertyInfo Property, string Name, bool Required, bool Nested);

    private static readonly ConcurrentDictionary<Type, Spec[]> Specs = new();

    /// <summary>Registered once, on the group every feature maps into (Program.cs).</summary>
    public static EndpointFilterDelegate Factory(EndpointFilterFactoryContext ctx, EndpointFilterDelegate next)
    {
        var bodies = ctx.MethodInfo.GetParameters()
            .Select((p, i) => (Index: i, Type: p.ParameterType))
            .Where(x => IsRequestRecord(x.Type))
            .ToArray();
        if (bodies.Length == 0)
            return next;

        return async ic =>
        {
            foreach (var (index, _) in bodies)
            {
                var arg = index < ic.Arguments.Count ? ic.Arguments[index] : null;
                // No body at all: the framework has already answered 400.
                if (arg is null) continue;
                var missing = FirstMissing(arg, "", 0);
                if (missing is not null)
                    throw new DomainException("MISSING_FIELD",
                        $"'{missing}' is required and was not sent.", 400);
            }
            return await next(ic);
        };
    }

    // A request body is one of the project's records: services and the
    // framework's own types are not, and DI hands those in.
    private static bool IsRequestRecord(Type t) =>
        t.IsClass && t.Namespace?.StartsWith("Fcms.Api", StringComparison.Ordinal) == true
        && t.GetMethod("<Clone>$") is not null;

    private static string? FirstMissing(object value, string prefix, int depth)
    {
        foreach (var s in SpecsFor(value.GetType()))
        {
            var v = s.Property.GetValue(value);
            var name = prefix + s.Name;
            if (v is null)
            {
                if (s.Required) return name;
                continue;
            }
            if (depth >= 2 || !s.Nested) continue;
            if (v is IEnumerable list and not string)
            {
                var k = 0;
                foreach (var item in list)
                {
                    if (item is not null && IsRequestRecord(item.GetType()))
                    {
                        var inner = FirstMissing(item, $"{name}[{k}].", depth + 1);
                        if (inner is not null) return inner;
                    }
                    k++;
                }
            }
            else if (IsRequestRecord(v.GetType()))
            {
                var inner = FirstMissing(v, name + ".", depth + 1);
                if (inner is not null) return inner;
            }
        }
        return null;
    }

    private static Spec[] SpecsFor(Type t) => Specs.GetOrAdd(t, type =>
    {
        var nullability = new NullabilityInfoContext();
        return type.GetProperties(BindingFlags.Public | BindingFlags.Instance)
            .Where(p => p.CanRead && p.GetIndexParameters().Length == 0 && !p.PropertyType.IsValueType)
            .Select(p => new Spec(
                p,
                char.ToLowerInvariant(p.Name[0]) + p.Name[1..],
                nullability.Create(p).ReadState == NullabilityState.NotNull,
                p.PropertyType != typeof(string)))
            .ToArray();
    });
}
