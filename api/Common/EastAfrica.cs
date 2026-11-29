namespace Fcms.Api.Common;

/// <summary>
/// The countries FCMS is set up for, each with the currency a company there
/// keeps its books in by default and its clock. The database allows the same
/// countries (tenant_country_code_check). A company picks its country and its
/// currency when it is created; one company keeps one set of books, so one
/// currency, at every one of its sites.
/// </summary>
public static class EastAfrica
{
    /// <summary>Country code to default currency and timezone.</summary>
    public static readonly IReadOnlyDictionary<string, (string Currency, string Timezone)> Countries =
        new Dictionary<string, (string, string)>(StringComparer.OrdinalIgnoreCase)
        {
            ["UG"] = ("UGX", "Africa/Kampala"),
            ["KE"] = ("KES", "Africa/Nairobi"),
            ["TZ"] = ("TZS", "Africa/Dar_es_Salaam"),
            ["RW"] = ("RWF", "Africa/Kigali"),
            ["BI"] = ("BIF", "Africa/Bujumbura"),
            ["SS"] = ("SSP", "Africa/Juba"),
            ["CD"] = ("CDF", "Africa/Lubumbashi"),
        };

    /// <summary>
    /// Currencies a company may keep its books in: the countries' own, and US
    /// dollars, in which fuel is often priced in South Sudan and the DRC.
    /// </summary>
    public static readonly IReadOnlySet<string> Currencies =
        new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "UGX", "KES", "TZS", "RWF", "BIF", "SSP", "CDF", "USD" };
}
