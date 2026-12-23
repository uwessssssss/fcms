using Dapper;
using Fcms.Api.Common;
using Fcms.Api.Infrastructure;

namespace Fcms.Api.Features.Setup;

/// <summary>Dapper target: class with settable properties. See docs/DAPPER.md.</summary>
public sealed class TankInventoryRow
{
    public Guid Id { get; set; }
    public string Site { get; set; } = "";
    /// <summary>(1280) The other site that draws from this tank, if any.</summary>
    public string? SharedWith { get; set; }
    public string Grade { get; set; } = "";
    public string GradeCode { get; set; } = "";
    public string Code { get; set; } = "";

    public decimal CapacityLitres { get; set; }
    public decimal SafeFill { get; set; }
    public decimal DeadStock { get; set; }
    public decimal CurrentLitres { get; set; }
    public decimal? WaterLitres { get; set; }
    public decimal FillPct { get; set; }

    /// <summary>normal | low | critical | replenishing (fn_tank_status).</summary>
    public string Status { get; set; } = "normal";
    /// <summary>At or below this the tank is critical: order now. Set per tank.</summary>
    public decimal ReorderLitres { get; set; }

    public decimal? DrawRateLph { get; set; }
    public decimal? HoursToEmpty { get; set; }
    /// <summary>Trading days the stock above dead stock lasts at the recent draw.</summary>
    public decimal? DaysOfCover { get; set; }

    public DateTime? LastDelivery { get; set; }
    public DateTime? LastDipped { get; set; }
}

/// <summary>
/// Every tank, with enough to decide whether to order fuel.
///
/// THE DRAW RATE IS AN AVERAGE, and the name says litres per hour, so it is
/// worth being exact about what it means: a fortnight of sales divided by the
/// trading hours in a fortnight. It is not an instantaneous rate -- that needs
/// a gauge polling the tank, which this station does not have.
///
/// The difference matters on a forecourt. A tank selling 300 litres an hour
/// through a Friday afternoon and nothing overnight has the same daily average
/// as one selling steadily, and only one of them runs dry before the morning.
/// So the hours-to-empty figure is honest about being a planning number, not a
/// countdown.
///
/// STATUS is fn_tank_status (1050): critical at or below the tank's own reorder
/// level, low at 30% of its size, and a tank that took a delivery today is
/// REPLENISHING rather than low, however little is in it.
/// Colouring a delivery in progress as an alarm is how an operator learns to
/// ignore the colour.
/// </summary>
public sealed class TankInventoryService
{
    private static readonly HashSet<string> CompanyWide =
        new(StringComparer.OrdinalIgnoreCase) { "HEAD_OFFICE", "AUDITOR", "SYSTEM_ADMIN" };

    private readonly IUnitOfWork _uow;
    private readonly ICurrentUser _user;

    public TankInventoryService(IUnitOfWork uow, ICurrentUser user)
        => (_uow, _user) = (uow, user);

    public async Task<IReadOnlyList<TankInventoryRow>> ListAsync(CancellationToken ct)
    {
        if (!_user.Can("report.view") && !_user.Can("dip.record"))
            throw new DomainException("NOT_PERMITTED",
                "Tank inventory needs the report.view or dip.record permission.", 403);

        var conn = await _uow.ConnectionAsync(ct);

        return (await conn.QueryAsync<TankInventoryRow>(new CommandDefinition(
            """
            -- Each tank's figures computed once (audit of 16 Dec 2026, item 9):
            -- the draw rate ran five times per tank and book stock up to five,
            -- and the latest dip was sorted out of every site's dips before
            -- the station filter. OFFSET 0 keeps the planner from inlining a
            -- lateral back into each place it is used.
            SELECT t.id                       AS Id,
                   si.name                    AS Site,
                   (SELECT name FROM site WHERE id = t.shared_site_id) AS SharedWith,
                   p.name                     AS Grade,
                   p.code                     AS GradeCode,
                   t.code                     AS Code,
                   t.nominal_litres           AS CapacityLitres,
                   t.safe_fill                AS SafeFill,
                   t.dead_stock               AS DeadStock,
                   cur.litres                 AS CurrentLitres,
                   d.water_litres             AS WaterLitres,
                   round(cur.litres / NULLIF(t.nominal_litres, 0) * 100, 1) AS FillPct,

                   -- One definition, shared with the dashboard and the alerts (1050):
                   -- critical at or below the tank's own reorder level.
                   fn_tank_status(t.id)       AS Status,
                   t.reorder_litres           AS ReorderLitres,

                   -- Litres an hour and a day, over the days the site traded: nozzle
                   -- sales, truck loads and transfers out (a depot has no nozzles).
                   round(dr.per_day / 24.0, 1) AS DrawRateLph,
                   CASE WHEN dr.per_day > 0
                        THEN round(GREATEST(0, cur.litres - t.dead_stock) / (dr.per_day / 24.0), 1)
                   END                        AS HoursToEmpty,
                   CASE WHEN dr.per_day > 0
                        THEN round(GREATEST(0, cur.litres - t.dead_stock) / dr.per_day, 1)
                   END                        AS DaysOfCover,

                   ld.at                      AS LastDelivery,
                   d.captured_at              AS LastDipped
              FROM tank t
              JOIN site si    ON si.id = t.site_id
              JOIN product p  ON p.id = t.product_id
              LEFT JOIN LATERAL (
                SELECT product_litres, water_litres, captured_at
                  FROM dip_reading WHERE tank_id = t.id
                 ORDER BY captured_at DESC LIMIT 1
              ) d ON TRUE
              CROSS JOIN LATERAL (
                SELECT COALESCE(d.product_litres, fn_book_stock(t.id)) AS litres OFFSET 0
              ) cur
              CROSS JOIN LATERAL (
                SELECT fn_tank_draw_per_day(t.id) AS per_day OFFSET 0
              ) dr
              LEFT JOIN LATERAL (
                SELECT max(dv.decant_ended_at) AS at
                  FROM delivery_line dl
                  JOIN delivery dv ON dv.id = dl.delivery_id
                 WHERE dl.tank_id = t.id AND dv.decant_ended_at IS NOT NULL
              ) ld ON TRUE
             WHERE t.is_active
               -- A station's own tanks; head office every site's. Station staff
               -- were sent every station's stock and screens filtered it after.
               -- (1280) and a tank another site owns that this one draws from
               AND (@site::uuid IS NULL OR t.site_id = @site OR t.shared_site_id = @site)
             ORDER BY si.name, t.code
            """,
            new { site = CompanyWide.Contains(_user.Role) ? (Guid?)null : _user.SiteId },
            transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }
}

public static class TankInventoryEndpoints
{
    public static void MapTankInventory(this IEndpointRouteBuilder app)
    {
        app.MapGet("/api/v1/inventory/tanks",
            async (TankInventoryService s, CancellationToken ct) =>
                Results.Ok(await s.ListAsync(ct)))
           .RequireAuthorization();
    }
}
