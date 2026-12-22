using Dapper;
using Fcms.Api.Common;
using Fcms.Api.Infrastructure;

namespace Fcms.Api.Features.Approvals;

/// <summary>
/// (1290) Everything that waits for head office, in one list, oldest first,
/// with how long it has waited: short or over trucks, fuel stock counts,
/// depot loads below the floor price and shop stock write-offs.
/// </summary>
public sealed class ApprovalsService
{
    private readonly IUnitOfWork _uow;
    private readonly ICurrentUser _user;

    public ApprovalsService(IUnitOfWork uow, ICurrentUser user) => (_uow, _user) = (uow, user);

    public async Task<IReadOnlyList<ApprovalRow>> WaitingAsync(CancellationToken ct)
    {
        if (!_user.Can("report.view"))
            throw new DomainException("FORBIDDEN", "The approvals list is head office's.", 403);
        var conn = await _uow.ConnectionAsync(ct);
        return (await conn.QueryAsync<ApprovalRow>(new CommandDefinition(
            """
            SELECT * FROM (
              SELECT 'TRUCK' AS Kind, d.id AS Id, si.name AS SiteName,
                     'Truck ' || COALESCE(d.truck_reg, '?') || ', note ' || d.delivery_note_no
                       || COALESCE(' (' || NULLIF(d.transporter, '') || ')', '') AS Summary,
                     ts.loss_litres AS Litres, ts.gain_litres AS GainLitres, ts.loss_value AS Amount,
                     rb.full_name AS RequestedByName, COALESCE(d.decant_ended_at, d.created_at) AS WaitingSince,
                     '/inventory/deliveries' AS ActAt
                FROM delivery d JOIN site si ON si.id = d.site_id
                LEFT JOIN staff rb ON rb.id = d.received_by
                LEFT JOIN LATERAL (SELECT SUM(loss_litres) AS loss_litres, SUM(gain_litres) AS gain_litres,
                                          SUM(loss_value) AS loss_value
                                     FROM v_truck_statement WHERE delivery_id = d.id) ts ON TRUE
               WHERE d.status = 'RECEIVED' AND d.approved_at IS NULL
              UNION ALL
              SELECT 'STOCK_COUNT', c.id, si.name,
                     initcap(lower(c.kind)) || ' fuel stock count of ' || c.counted_on::text,
                     NULL, NULL, NULL, cb.full_name, c.created_at, '/stock-counts'
                FROM stock_count c JOIN site si ON si.id = c.site_id LEFT JOIN staff cb ON cb.id = c.counted_by
               WHERE c.status IN ('COUNTED', 'APPROVED') AND c.posted_at IS NULL
              UNION ALL
              SELECT 'PRICE', r.id, si.name,
                     cu.name || ': ' || p.code || ' at ' || r.unit_price::text || ' (floor ' || r.floor_price::text || '). ' || r.reason,
                     r.litres, NULL, round(r.litres * (r.floor_price - r.unit_price), 2), rq.full_name, r.requested_at, '/depot'
                FROM price_request r JOIN site si ON si.id = r.site_id JOIN credit_customer cu ON cu.id = r.customer_id
                JOIN product p ON p.id = r.product_id JOIN staff rq ON rq.id = r.requested_by
               WHERE r.status = 'PENDING'
              UNION ALL
              SELECT 'WRITEOFF', w.id, si.name,
                     w.qty::text || ' x ' || i.name || ' ' || lower(replace(replace(w.kind::text, '_OUT', ''), '_', ' ')) || '. ' || w.reason,
                     NULL, NULL, round(w.qty * COALESCE(fn_dry_avg_cost(w.item_id, w.site_id, now()), 0), 2),
                     rq.full_name, w.requested_at, '/approvals'
                FROM dry_writeoff w JOIN site si ON si.id = w.site_id JOIN dry_item i ON i.id = w.item_id
                JOIN staff rq ON rq.id = w.requested_by
               WHERE w.status = 'PENDING'
            ) x
            ORDER BY WaitingSince
            """, transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }
}

/// <summary>Dapper target: class with settable properties. See docs/DAPPER.md.</summary>
public sealed class ApprovalRow
{
    /// <summary>TRUCK, STOCK_COUNT, PRICE or WRITEOFF.</summary>
    public string Kind { get; set; } = "";
    public Guid Id { get; set; }
    public string SiteName { get; set; } = "";
    public string Summary { get; set; } = "";
    public decimal? Litres { get; set; }
    public decimal? GainLitres { get; set; }
    /// <summary>Trucks: the loss at cost. Prices: what the discount below the floor gives away. Write-offs: at cost.</summary>
    public decimal? Amount { get; set; }
    public string? RequestedByName { get; set; }
    public DateTime WaitingSince { get; set; }
    /// <summary>The screen where it is approved.</summary>
    public string ActAt { get; set; } = "";
}

public static class ApprovalsEndpoints
{
    public static void MapApprovals(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api/approvals").RequireAuthorization();
        g.MapGet("", async (ApprovalsService s, CancellationToken ct) => Results.Ok(await s.WaitingAsync(ct)));
    }
}
