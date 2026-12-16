using Dapper;
using Fcms.Api.Common;
using Fcms.Api.Infrastructure;
using Npgsql;

namespace Fcms.Api.Features.Group;

// Dapper targets: classes with settable properties (docs/DAPPER.md).

/// <summary>
/// One company of the group for a month, in its OWN currency, with the rates
/// to convert it (units of its currency per 1 of the reporting currency).
/// A rate is null when none was entered for the month: never 0, never guessed.
/// </summary>
public sealed class GroupCompanyRow
{
    public Guid TenantId { get; set; }
    public string Company { get; set; } = "";
    public string Country { get; set; } = "";
    public string Currency { get; set; } = "";
    public bool IsActive { get; set; }
    public string ReportingCurrency { get; set; } = "";
    public decimal? AverageRate { get; set; }
    public decimal? ClosingRate { get; set; }
    public decimal Sales { get; set; }
    public decimal GrossMargin { get; set; }
    public decimal StockGainLoss { get; set; }
    public decimal NetResult { get; set; }
    public decimal LitresSold { get; set; }
    public decimal CashAndBank { get; set; }
    public decimal Receivables { get; set; }
    public decimal FuelStock { get; set; }
    public decimal FuelStockLitres { get; set; }
    public decimal Payables { get; set; }
}

public sealed class GroupSummaryRow
{
    public string GroupName { get; set; } = "";
    public string ReportingCurrency { get; set; } = "";
    /// <summary>The currencies, other than the reporting one, that need a rate.</summary>
    public string[] Currencies { get; set; } = [];
}

/// <param name="Currency">A currency one of the group's companies keeps, not the reporting one.</param>
/// <param name="Month">Any day of the month: yyyy-mm-dd.</param>
/// <param name="AverageRate">Units of the currency per 1 of the reporting currency, the month's average.</param>
/// <param name="ClosingRate">The same, at the month's end.</param>
public record SetGroupRate(string Currency, DateOnly Month, decimal AverageRate, decimal ClosingRate);

/// <summary>
/// The group view (1090). Every figure comes from fn_group_report, which reads
/// past row security as fcms_group, a role that can only read, and returns
/// totals per company of the CALLER's group -- never a row of anyone's books.
/// The database decides who may read and set; this service passes the request on.
/// </summary>
public sealed class GroupService
{
    private readonly IUnitOfWork _uow;
    private readonly ICurrentUser _user;

    public GroupService(IUnitOfWork uow, ICurrentUser user) => (_uow, _user) = (uow, user);

    public async Task<GroupSummaryRow?> SummaryAsync(CancellationToken ct)
    {
        Require("group.view");
        var conn = await _uow.ConnectionAsync(ct);
        try
        {
            return await conn.QuerySingleOrDefaultAsync<GroupSummaryRow>(new CommandDefinition(
                "SELECT group_name AS GroupName, reporting_currency AS ReportingCurrency, currencies AS Currencies FROM fn_group_summary()",
                transaction: _uow.Transaction, cancellationToken: ct));
        }
        catch (PostgresException ex)
        {
            // In no group: an answer, not a failure. The screen says what to do.
            var e = PostgresErrors.Translate(ex);
            if (e.Code == "NOT_IN_A_GROUP") return null;
            throw e;
        }
    }

    public async Task<List<GroupCompanyRow>> ReportAsync(DateOnly month, CancellationToken ct)
    {
        Require("group.view");
        var conn = await _uow.ConnectionAsync(ct);
        try
        {
            return (await conn.QueryAsync<GroupCompanyRow>(new CommandDefinition(
                """
                SELECT tenant_id AS TenantId, company AS Company, country AS Country, currency AS Currency,
                       is_active AS IsActive, reporting_currency AS ReportingCurrency,
                       average_rate AS AverageRate, closing_rate AS ClosingRate,
                       sales AS Sales, gross_margin AS GrossMargin, stock_gain_loss AS StockGainLoss,
                       net_result AS NetResult, litres_sold AS LitresSold,
                       cash_and_bank AS CashAndBank, receivables AS Receivables, fuel_stock AS FuelStock,
                       fuel_stock_litres AS FuelStockLitres, payables AS Payables
                  FROM fn_group_report(@month::date)
                """,
                new { month = month.ToDateTime(TimeOnly.MinValue) },
                transaction: _uow.Transaction, cancellationToken: ct))).ToList();
        }
        catch (PostgresException ex) { throw PostgresErrors.Translate(ex); }
    }

    public async Task SetRateAsync(SetGroupRate r, CancellationToken ct)
    {
        Require("group.rates");
        var conn = await _uow.ConnectionAsync(ct);
        try
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "SELECT fn_group_set_rate(@currency::char(3), @month::date, @average, @closing)",
                new { currency = r.Currency, month = r.Month.ToDateTime(TimeOnly.MinValue),
                      average = r.AverageRate, closing = r.ClosingRate },
                transaction: _uow.Transaction, cancellationToken: ct));
        }
        catch (PostgresException ex) { throw PostgresErrors.Translate(ex); }
    }

    private void Require(string permission)
    {
        if (!_user.IsAuthenticated)
            throw new DomainException("UNAUTHENTICATED", "Sign in to continue.", 401);
        if (!_user.Can(permission))
            throw new DomainException("FORBIDDEN", permission == "group.rates"
                ? "Only head office sets the group's exchange rates."
                : "Head office and auditors read the group view.", 403);
    }
}

public static class GroupEndpoints
{
    public static void MapGroupView(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api/group").RequireAuthorization();

        g.MapGet("/", async (GroupService s, CancellationToken ct) =>
            Results.Ok(await s.SummaryAsync(ct)));

        g.MapGet("/report", async (DateOnly month, GroupService s, CancellationToken ct) =>
            Results.Ok(await s.ReportAsync(month, ct)));

        g.MapPost("/rates", async (SetGroupRate req, GroupService s, CancellationToken ct) =>
        {
            await s.SetRateAsync(req, ct);
            return Results.Ok(new { saved = true });
        });
    }
}
