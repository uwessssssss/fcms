using System.Text.Json;
using Dapper;
using Fcms.Api.Common;
using Fcms.Api.Infrastructure;
using Npgsql;

namespace Fcms.Api.Features.Depot;

/// <summary>Dapper target: class with settable properties. See docs/DAPPER.md.</summary>
public sealed class BulkSaleRow
{
    public Guid Id { get; set; }
    /// <summary>The buyer: a load opens their statement.</summary>
    public Guid CustomerId { get; set; }
    public string InvoiceNo { get; set; } = "";
    public string TruckReg { get; set; } = "";
    public string? DriverName { get; set; }
    public string? Destination { get; set; }
    public string CustomerName { get; set; } = "";
    public string ProductCode { get; set; } = "";
    public string TankCode { get; set; } = "";
    public decimal Litres { get; set; }
    public decimal? MeteredLitres { get; set; }
    public decimal? DippedLitres { get; set; }
    public string Basis { get; set; } = "";
    public decimal UnitPrice { get; set; }
    /// <summary>Null for anyone without report.view (SeesCost).</summary>
    public decimal? UnitCost { get; set; }
    /// <summary>Sold under cost. Sent to everyone: it is the control, without the figure.</summary>
    public bool BelowCost { get; set; }
    public decimal Amount { get; set; }
    public string PaymentTerms { get; set; } = "";
    public DateTime LoadedAt { get; set; }
    public string RecordedByName { get; set; } = "";
    /// <summary>The depot's day the load belongs to (fn_business_date).</summary>
    public DateOnly BusinessDate { get; set; }
    /// <summary>The time it loaded on the depot's own clock (920).</summary>
    public string? LoadedClock { get; set; }
    public Guid SiteId { get; set; }
}

public record RecordBulkSale(Guid TankId, Guid CustomerId, string InvoiceNo,
    string TruckReg, string? DriverName, string? Destination,
    decimal? MeteredLitres, decimal? DippedLitres, string Basis,
    decimal UnitPrice, string PaymentTerms, string[]? SealNumbers,
    Guid? PriceRequestId = null);   // (1260) below head office's floor: the approved request that allows it

/// <summary>(1260) Head office's floor for a product: every depot, or one.</summary>
public record SetFloorPrice(Guid ProductId, Guid? SiteId, decimal UnitPrice);
/// <summary>(1260) A depot asks head office for a load below the floor.</summary>
public record RequestPrice(Guid TankId, Guid CustomerId, decimal UnitPrice, decimal Litres, string Reason);
public record DecidePrice(bool Approve, string? Note);

/// <summary>Dapper target: class with settable properties. See docs/DAPPER.md.</summary>
public sealed class FloorPriceRow
{
    public Guid ProductId { get; set; }
    public string ProductCode { get; set; } = "";
    public Guid? SiteId { get; set; }
    public string? SiteName { get; set; }
    public decimal UnitPrice { get; set; }
    public DateTime EffectiveFrom { get; set; }
    public string SetByName { get; set; } = "";
}

/// <summary>Dapper target: class with settable properties. See docs/DAPPER.md.</summary>
public sealed class PriceRequestRow
{
    public Guid Id { get; set; }
    public string SiteName { get; set; } = "";
    public Guid CustomerId { get; set; }
    public string CustomerName { get; set; } = "";
    public Guid ProductId { get; set; }
    public string ProductCode { get; set; } = "";
    public decimal UnitPrice { get; set; }
    public decimal FloorPrice { get; set; }
    public decimal Litres { get; set; }
    public string Reason { get; set; } = "";
    public string RequestedByName { get; set; } = "";
    public DateTime RequestedAt { get; set; }
    public string Status { get; set; } = "";
    public string? DecidedByName { get; set; }
    public DateTime? DecidedAt { get; set; }
    public string? DecisionNote { get; set; }
}

/// <summary>Dapper target: class with settable properties. See docs/DAPPER.md.</summary>
public sealed class TransferRow
{
    public Guid Id { get; set; }
    public string Reference { get; set; } = "";
    public string FromSite { get; set; } = "";
    public string FromTank { get; set; } = "";
    public string ToSite { get; set; } = "";
    public string ToTank { get; set; } = "";
    public string ProductCode { get; set; } = "";
    public decimal Litres { get; set; }
    /// <summary>(1250) What reached the receiving tank, and why any is missing.</summary>
    public decimal ReceivedLitres { get; set; }
    public string? LossReason { get; set; }
    /// <summary>Null for anyone without report.view: cost is not a forecourt figure.</summary>
    public decimal? UnitCost { get; set; }
    /// <summary>Null for anyone without report.view.</summary>
    public decimal? Value { get; set; }
    public string? TruckReg { get; set; }
    public DateTime MovedAt { get; set; }
    public string RecordedByName { get; set; } = "";
}

public record RecordTransfer(string Reference, Guid FromTankId, Guid ToTankId,
    decimal Litres, string? TruckReg,
    decimal? ReceivedLitres = null, string? LossReason = null);   // (1250) what reached the station; null: all of it

/// <summary>Dapper target: class with settable properties. See docs/DAPPER.md.</summary>
public sealed class SitePerformanceRow
{
    public Guid SiteId { get; set; }
    public string SiteCode { get; set; } = "";
    public string SiteName { get; set; } = "";
    public string SiteKind { get; set; } = "";
    public DateOnly BusinessDate { get; set; }
    public decimal RetailLitres { get; set; }
    public decimal RetailRevenue { get; set; }
    public decimal RetailCost { get; set; }
    public decimal BulkLitres { get; set; }
    public decimal BulkRevenue { get; set; }
    public decimal BulkCost { get; set; }
    public decimal Revenue { get; set; }
    public decimal Cost { get; set; }
    public decimal Margin { get; set; }
}

/// <summary>Dapper target: class with settable properties. See docs/DAPPER.md.</summary>
public sealed class BelowCostRow
{
    public Guid Id { get; set; }
    public string InvoiceNo { get; set; } = "";
    public string TruckReg { get; set; } = "";
    public string CustomerName { get; set; } = "";
    public string ProductCode { get; set; } = "";
    public DateTime LoadedAt { get; set; }
    public decimal Litres { get; set; }
    public decimal UnitPrice { get; set; }
    public decimal UnitCost { get; set; }
    public decimal MarginPerLitre { get; set; }
    public decimal Margin { get; set; }
}

/// <summary>
/// The depot side of the yard.
///
/// A depot is not a station with bigger numbers. It sells whole loads against a
/// truck registration, on credit, at margins measured in single shillings per
/// litre -- and it can run an entire month below cost without anyone noticing,
/// because the volumes are large and the per-litre gap is small.
///
/// So two things are surfaced hard here that a retail system never needs:
/// whether a load went out under its own cost, and whether the two ways of
/// measuring it agreed.
/// </summary>

/// <summary>Dapper target: class with settable properties. See docs/DAPPER.md.</summary>
public sealed class DepotDayRow
{
    public Guid ShiftId { get; set; }
    public DateOnly BusinessDate { get; set; }
    public string State { get; set; } = "";
    public DateTime OpenedAt { get; set; }
    public DateTime? ClosedAt { get; set; }
    public int Loads { get; set; }
    public decimal LitresOut { get; set; }
    public decimal Revenue { get; set; }
    /// <summary>Null for anyone without report.view: cost is not a forecourt figure.</summary>
    public decimal? Cost { get; set; }
    /// <summary>Null for anyone without report.view: revenue less margin is the cost.</summary>
    public decimal? Margin { get; set; }
    public int LoadsBelowCost { get; set; }
    public int TransfersOut { get; set; }
    public decimal TransferLitres { get; set; }
    public int DeliveriesIn { get; set; }
    public decimal DeliveredLitres { get; set; }
    /// <summary>DAY or NIGHT (820).</summary>
    public string Label { get; set; } = "DAY";
}

/// <summary>
/// A depot-day dip, in LITRES. See OpeningDip for why.
///
/// The screen was sending productLitres while this record still bound DipMm,
/// so every depot day opened and closed on a dip of ZERO -- no error, just a
/// tank the books believed was empty.
/// </summary>
public record DepotDip(Guid TankId, decimal ProductLitres, decimal? WaterLitres,
    decimal? DipMm, decimal? WaterDipMm,
    string? VarianceReason);

/// <summary>Open a depot shift: DAY or NIGHT (820), with every tank dipped.</summary>
public record OpenDepotDay(Guid SiteId, List<DepotDip> Dips, string? Label = null);

public record CloseDepotDay(List<DepotDip> Dips, string Reason, string? Note);

public sealed class DepotService
{
    private readonly IUnitOfWork _uow;
    private readonly ICurrentUser _user;

    public DepotService(IUnitOfWork uow, ICurrentUser user) => (_uow, _user) = (uow, user);

    /// <summary>
    /// Record a load going out.
    ///
    /// The price is NOT taken from the shift price table -- wholesale is
    /// negotiated per customer and per load, which is exactly why it needs
    /// watching. What the system does instead is capture the cost at the moment
    /// of sale, so the margin on this load can never be rewritten by a later
    /// delivery changing the weighted average.
    /// </summary>
    public async Task<object> RecordBulkSaleAsync(RecordBulkSale r, CancellationToken ct)
    {
        Require("delivery.receive");

        if (r.Basis is not ("METER" or "DIP"))
            throw new DomainException("INVALID_BASIS", "Say how the load was measured: METER or DIP.", 400);
        var litres = r.Basis == "METER" ? r.MeteredLitres : r.DippedLitres;
        if (litres is null or <= 0)
            throw new DomainException("NO_QUANTITY",
                $"Basis is {r.Basis} but no {r.Basis.ToLowerInvariant()} figure was given.");
        if (r.UnitPrice <= 0)
            throw new DomainException("INVALID_PRICE", "A price per litre is required.");
        if (string.IsNullOrWhiteSpace(r.TruckReg))
            throw new DomainException("TRUCK_REQUIRED",
                "A wholesale load needs the truck registration. It is the only thing "
                + "linking the invoice to fuel that physically left the yard.");

        var conn = await _uow.ConnectionAsync(ct);
        await TankLock.TakeAsync(conn, _uow, ct, r.TankId);
        try
        {
            var ctx = await conn.QuerySingleOrDefaultAsync<TankCostContext>(
                new CommandDefinition(
                    """
                    SELECT t.site_id AS SiteId, t.product_id AS ProductId,
                           COALESCE(fn_weighted_avg_cost(t.id), 0) AS UnitCost,
                           fn_book_stock(t.id) - t.dead_stock      AS Available,
                           t.code                                  AS TankCode
                      FROM tank t WHERE t.id = @tank
                    """,
                    new { tank = r.TankId },
                    transaction: _uow.Transaction, cancellationToken: ct));

            if (ctx is null)
                throw new DomainException("UNKNOWN_TANK", "That tank does not exist.", 404);

            // (1250) The depot closes every 24 hours: an overdue depot sends nothing.
            await conn.ExecuteAsync(new CommandDefinition(
                "SELECT fn_require_depot_shift_current(@site)", new { site = ctx.SiteId },
                transaction: _uow.Transaction, cancellationToken: ct));

            // Refuse here rather than letting the deferred trigger catch it, so
            // the message can say how much is actually available.
            if (litres > ctx.Available)
                throw new DomainException("NOT_ENOUGH_FUEL",
                    $"{ctx.TankCode} holds {ctx.Available:N0} sellable litres and this "
                    + $"load is {litres:N0}. Book the delivery first, or check the "
                    + "quantity -- selling fuel that is not there is how a tank ends "
                    + "up thousands of litres negative on paper.");

            var amount = Math.Round(litres.Value * r.UnitPrice, 2);

            var id = await conn.ExecuteScalarAsync<Guid>(new CommandDefinition(
                """
                INSERT INTO bulk_sale
                  (tenant_id, site_id, tank_id, product_id, customer_id, invoice_no,
                   truck_reg, driver_name, destination, metered_litres, dipped_litres,
                   litres, basis, unit_price, amount, unit_cost, payment_terms,
                   seal_numbers, recorded_by, price_request_id)
                VALUES (@tenant, @site, @tank, @product, @customer, @invoiceNo,
                        @truckReg, @driver, @destination, @metered, @dipped,
                        @litres, @basis, @price, @amount, @cost, @terms,
                        @seals, @actor, @priceRequest)
                RETURNING id
                """,
                new
                {
                    tenant = _user.TenantId, site = ctx.SiteId, tank = r.TankId,
                    product = ctx.ProductId, customer = r.CustomerId,
                    invoiceNo = r.InvoiceNo.Trim(), truckReg = r.TruckReg.Trim().ToUpperInvariant(),
                    driver = r.DriverName, destination = r.Destination,
                    metered = r.MeteredLitres, dipped = r.DippedLitres,
                    litres, basis = r.Basis, price = r.UnitPrice, amount,
                    cost = ctx.UnitCost, terms = r.PaymentTerms,
                    seals = r.SealNumbers, actor = _user.StaffId, priceRequest = r.PriceRequestId
                },
                transaction: _uow.Transaction, cancellationToken: ct));

            await conn.ExecuteAsync(new CommandDefinition(
                """
                INSERT INTO fuel_movement
                  (tenant_id, site_id, tank_id, product_id, kind, litres, signed_litres,
                   unit_cost, unit_price, bulk_sale_id, occurred_at, recorded_by)
                VALUES (@tenant, @site, @tank, @product, 'BULK_OUT', @litres, -@litres,
                        @cost, @price, @sale, now(), @actor)
                """,
                new
                {
                    tenant = _user.TenantId, site = ctx.SiteId, tank = r.TankId,
                    product = ctx.ProductId, litres, cost = ctx.UnitCost,
                    price = r.UnitPrice, sale = id, actor = _user.StaffId
                },
                transaction: _uow.Transaction, cancellationToken: ct));

            // A credit load IS a receivable. Done in the database rather than
            // here, so a load recorded by an import or a script cannot skip it
            // and so the credit limit is enforced on every path.
            var creditSaleId = await conn.ExecuteScalarAsync<Guid?>(new CommandDefinition(
                "SELECT fn_record_bulk_credit(@id)", new { id },
                transaction: _uow.Transaction, cancellationToken: ct));

            // Below cost is not an error -- a dealer may sell at a loss to move
            // ageing stock or hold a customer. It is a decision, and a decision
            // that large should be visible to somebody who did not make it.
            var belowCost = r.UnitPrice < ctx.UnitCost;
            if (belowCost)
                await conn.ExecuteAsync(new CommandDefinition(
                    """
                    SELECT fn_raise_flag(@tenant, @site, NULL, 'bulk_sale', @id::text,
                             'SOLD_BELOW_COST', 'CRITICAL',
                             jsonb_build_object('invoice', @invoiceNo, 'truck', @truckReg,
                               'litres', @litres, 'price', @price, 'cost', @cost,
                               'loss', round((@cost - @price) * @litres, 2)))
                    """,
                    new
                    {
                        tenant = _user.TenantId, site = ctx.SiteId, id,
                        invoiceNo = r.InvoiceNo, truckReg = r.TruckReg,
                        litres, price = r.UnitPrice, cost = ctx.UnitCost
                    },
                    transaction: _uow.Transaction, cancellationToken: ct));

            // The two measurements disagreeing on a load worth millions is the
            // earliest sign that a gantry meter is drifting.
            decimal? divergence = null;
            if (r.MeteredLitres is > 0 && r.DippedLitres is > 0)
                divergence = r.MeteredLitres.Value - r.DippedLitres.Value;

            return new
            {
                bulkSaleId = id,
                creditSaleId,
                amount,
                unitCost = SeesCost ? ctx.UnitCost : (decimal?)null,
                marginPerLitre = SeesCost ? Math.Round(r.UnitPrice - ctx.UnitCost, 4) : (decimal?)null,
                belowCost,
                divergenceLitres = divergence,
            };
        }
        catch (PostgresException ex) { throw PostgresErrors.Translate(ex); }
    }

    public async Task<IReadOnlyList<BulkSaleRow>> BulkSalesAsync(DateOnly from, DateOnly to, Guid? site,
                                                                 CancellationToken ct)
    {
        // Depot trading figures: it had no permission check of its own, so any signed-in
        // user in the company could read it.
        if (!_user.Can("report.view") && !_user.Can("shift.open"))
            throw new DomainException("FORBIDDEN", "This needs report.view or shift.open.", 403);

        var conn = await _uow.ConnectionAsync(ct);
        return (await conn.QueryAsync<BulkSaleRow>(new CommandDefinition(
            """
            SELECT bs.id AS Id, bs.invoice_no AS InvoiceNo, bs.truck_reg AS TruckReg,
                   bs.customer_id AS CustomerId,
                   bs.driver_name AS DriverName, bs.destination AS Destination,
                   c.name AS CustomerName, p.code AS ProductCode, t.code AS TankCode,
                   bs.litres AS Litres, bs.metered_litres AS MeteredLitres,
                   bs.dipped_litres AS DippedLitres, bs.basis AS Basis,
                   bs.unit_price AS UnitPrice,
                   CASE WHEN @seesCost THEN bs.unit_cost END AS UnitCost,
                   COALESCE(bs.unit_price < bs.unit_cost, false) AS BelowCost,
                   bs.amount AS Amount, bs.payment_terms AS PaymentTerms,
                   bs.loaded_at AS LoadedAt, s.full_name AS RecordedByName,
                   fn_business_date(bs.site_id, bs.loaded_at) AS BusinessDate,
                   fn_site_clock(bs.site_id, bs.loaded_at) AS LoadedClock,
                   bs.site_id AS SiteId
              FROM bulk_sale bs
              JOIN credit_customer c ON c.id = bs.customer_id
              JOIN product p ON p.id = bs.product_id
              JOIN tank t    ON t.id = bs.tank_id
              JOIN staff s   ON s.id = bs.recorded_by
             -- The depot's day, not the calendar's: a load at 02:00 belongs to
             -- the night shift that began the evening before.
             WHERE bs.loaded_at >= @from::date - 3 AND bs.loaded_at < @to::date + 4 AND fn_business_date(bs.site_id, bs.loaded_at) BETWEEN @from AND @to
               AND (@site::uuid IS NULL OR bs.site_id = @site)
               AND fn_station_scope_ok(bs.site_id)
             ORDER BY bs.loaded_at DESC
            """,
            new { from, to, site, seesCost = SeesCost },
            transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }

    public async Task<Guid> TransferAsync(RecordTransfer r, CancellationToken ct)
    {
        // (1250) Head office, or the sending depot's own managers and supervisors.
        if (!_user.Can("equipment.manage") && !_user.Can("shift.open"))
            throw new DomainException("FORBIDDEN", "A transfer is recorded by the sending depot or head office.", 403);
        if (r.Litres <= 0)
            throw new DomainException("INVALID_QUANTITY", "Litres must be more than zero.");

        var conn = await _uow.ConnectionAsync(ct);
        if (!_user.Can("equipment.manage"))
        {
            var from = await conn.ExecuteScalarAsync<Guid?>(new CommandDefinition(
                "SELECT site_id FROM tank WHERE id = @t", new { t = r.FromTankId },
                transaction: _uow.Transaction, cancellationToken: ct))
                ?? throw new DomainException("UNKNOWN_TANK", "That tank does not exist.", 404);
            await StationScope.RequireSiteAsync(conn, _uow, from, ct);
        }
        await TankLock.TakeAsync(conn, _uow, ct, r.FromTankId, r.ToTankId);
        try
        {
            return await conn.ExecuteScalarAsync<Guid>(new CommandDefinition(
                "SELECT fn_transfer_stock(@reference, @from, @to, @litres, @actor, @truck, now(), @received, @reason)",
                new
                {
                    reference = r.Reference.Trim(), from = r.FromTankId, to = r.ToTankId,
                    litres = r.Litres, actor = _user.StaffId, truck = r.TruckReg,
                    received = r.ReceivedLitres, reason = r.LossReason
                },
                transaction: _uow.Transaction, cancellationToken: ct));
        }
        catch (PostgresException ex) { throw PostgresErrors.Translate(ex); }
    }

    // === (1260) FLOOR PRICES AND REQUESTS BELOW THEM ==========================

    public async Task<IReadOnlyList<FloorPriceRow>> FloorPricesAsync(CancellationToken ct)
    {
        if (!_user.Can("report.view") && !_user.Can("shift.open"))
            throw new DomainException("FORBIDDEN", "This needs report.view or shift.open.", 403);
        var conn = await _uow.ConnectionAsync(ct);
        return (await conn.QueryAsync<FloorPriceRow>(new CommandDefinition(
            """
            SELECT DISTINCT ON (f.product_id, f.site_id)
                   f.product_id AS ProductId, p.code AS ProductCode, f.site_id AS SiteId, si.name AS SiteName,
                   f.unit_price AS UnitPrice, f.effective_from AS EffectiveFrom, st.full_name AS SetByName
              FROM product_floor_price f JOIN product p ON p.id = f.product_id
              JOIN staff st ON st.id = f.set_by LEFT JOIN site si ON si.id = f.site_id
             WHERE f.effective_from <= now()
             ORDER BY f.product_id, f.site_id, f.effective_from DESC, f.set_at DESC
            """, transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }

    public async Task<Guid> SetFloorPriceAsync(SetFloorPrice r, CancellationToken ct)
    {
        Require("report.view");   // and the database: head office only
        if (r.UnitPrice <= 0) throw new DomainException("INVALID_PRICE", "A floor price is more than zero.");
        var conn = await _uow.ConnectionAsync(ct);
        try
        {
            return await conn.ExecuteScalarAsync<Guid>(new CommandDefinition(
                "SELECT fn_set_floor_price(@p, @s, @price, @actor)",
                new { p = r.ProductId, s = r.SiteId, price = r.UnitPrice, actor = _user.StaffId },
                transaction: _uow.Transaction, cancellationToken: ct));
        }
        catch (PostgresException ex) { throw PostgresErrors.Translate(ex); }
    }

    public async Task<Guid> RequestPriceAsync(RequestPrice r, CancellationToken ct)
    {
        Require("delivery.receive");
        var conn = await _uow.ConnectionAsync(ct);
        var tank = await conn.QuerySingleOrDefaultAsync<(Guid SiteId, Guid ProductId)>(new CommandDefinition(
            "SELECT site_id AS SiteId, product_id AS ProductId FROM tank WHERE id = @t", new { t = r.TankId },
            transaction: _uow.Transaction, cancellationToken: ct));
        if (tank.SiteId == Guid.Empty) throw new DomainException("UNKNOWN_TANK", "That tank does not exist.", 404);
        await StationScope.RequireSiteAsync(conn, _uow, tank.SiteId, ct);
        try
        {
            return await conn.ExecuteScalarAsync<Guid>(new CommandDefinition(
                "SELECT fn_request_price(@site, @customer, @product, @price, @litres, @reason, @actor)",
                new { site = tank.SiteId, customer = r.CustomerId, product = tank.ProductId, price = r.UnitPrice,
                      litres = r.Litres, reason = r.Reason ?? "", actor = _user.StaffId },
                transaction: _uow.Transaction, cancellationToken: ct));
        }
        catch (PostgresException ex) { throw PostgresErrors.Translate(ex); }
    }

    public async Task DecidePriceAsync(Guid id, DecidePrice r, CancellationToken ct)
    {
        Require("report.view");   // and the database: head office only
        var conn = await _uow.ConnectionAsync(ct);
        try
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "SELECT fn_decide_price_request(@id, @ok, @note, @actor)",
                new { id, ok = r.Approve, note = r.Note, actor = _user.StaffId },
                transaction: _uow.Transaction, cancellationToken: ct));
        }
        catch (PostgresException ex) { throw PostgresErrors.Translate(ex); }
    }

    public async Task<IReadOnlyList<PriceRequestRow>> PriceRequestsAsync(string? status, CancellationToken ct)
    {
        if (!_user.Can("report.view") && !_user.Can("shift.open"))
            throw new DomainException("FORBIDDEN", "This needs report.view or shift.open.", 403);
        var conn = await _uow.ConnectionAsync(ct);
        return (await conn.QueryAsync<PriceRequestRow>(new CommandDefinition(
            """
            SELECT r.id AS Id, si.name AS SiteName, r.customer_id AS CustomerId, c.name AS CustomerName,
                   r.product_id AS ProductId, p.code AS ProductCode, r.unit_price AS UnitPrice,
                   r.floor_price AS FloorPrice, r.litres AS Litres, r.reason AS Reason,
                   rq.full_name AS RequestedByName, r.requested_at AS RequestedAt, r.status AS Status,
                   d.full_name AS DecidedByName, r.decided_at AS DecidedAt, r.decision_note AS DecisionNote
              FROM price_request r JOIN site si ON si.id = r.site_id JOIN credit_customer c ON c.id = r.customer_id
              JOIN product p ON p.id = r.product_id JOIN staff rq ON rq.id = r.requested_by
              LEFT JOIN staff d ON d.id = r.decided_by
             WHERE fn_station_scope_ok(r.site_id) AND (@status::text IS NULL OR r.status = @status)
               AND r.requested_at > now() - interval '90 days'
             ORDER BY r.requested_at DESC
            """, new { status = string.IsNullOrWhiteSpace(status) ? null : status.ToUpperInvariant() },
            transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }

    public async Task<IReadOnlyList<TransferRow>> TransfersAsync(int days,
                                                                 CancellationToken ct)
    {
        // Depot trading figures: it had no permission check of its own, so any signed-in
        // user in the company could read it.
        if (!_user.Can("report.view") && !_user.Can("shift.open"))
            throw new DomainException("FORBIDDEN", "This needs report.view or shift.open.", 403);

        var conn = await _uow.ConnectionAsync(ct);
        return (await conn.QueryAsync<TransferRow>(new CommandDefinition(
            """
            SELECT st.id AS Id, st.reference AS Reference,
                   fs.name AS FromSite, ft.code AS FromTank,
                   ts.name AS ToSite,   tt.code AS ToTank,
                   p.code AS ProductCode, st.litres AS Litres,
                   COALESCE(st.received_litres, st.litres) AS ReceivedLitres, st.loss_reason AS LossReason,
                   CASE WHEN @seesCost THEN st.unit_cost END AS UnitCost,
                   CASE WHEN @seesCost THEN st.value END AS Value,
                   st.truck_reg AS TruckReg, st.moved_at AS MovedAt,
                   s.full_name AS RecordedByName
              FROM stock_transfer st
              JOIN site fs ON fs.id = st.from_site_id
              JOIN site ts ON ts.id = st.to_site_id
              JOIN tank ft ON ft.id = st.from_tank_id
              JOIN tank tt ON tt.id = st.to_tank_id
              JOIN product p ON p.id = st.product_id
              JOIN staff s ON s.id = st.recorded_by
             WHERE st.moved_at > now() - (@days || ' days')::interval
               AND (fn_station_scope_ok(st.from_site_id) OR fn_station_scope_ok(st.to_site_id))
             ORDER BY st.moved_at DESC
            """,
            new { days, seesCost = SeesCost },
            transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }

    public async Task<IReadOnlyList<SitePerformanceRow>> PerformanceAsync(DateOnly from,
        DateOnly to, CancellationToken ct)
    {
        Require("report.view");
        var conn = await _uow.ConnectionAsync(ct);
        return (await conn.QueryAsync<SitePerformanceRow>(new CommandDefinition(
            """
            SELECT site_id AS SiteId, site_code AS SiteCode, site_name AS SiteName,
                   site_kind AS SiteKind, business_date AS BusinessDate,
                   retail_litres AS RetailLitres, retail_revenue AS RetailRevenue,
                   retail_cost AS RetailCost, bulk_litres AS BulkLitres,
                   bulk_revenue AS BulkRevenue, bulk_cost AS BulkCost,
                   revenue AS Revenue, cost AS Cost, margin AS Margin
              FROM v_site_performance
             WHERE business_date BETWEEN @from AND @to
               AND fn_station_scope_ok(site_id)
             ORDER BY business_date DESC, site_kind, site_code
            """,
            new { from, to },
            transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }

    public async Task<IReadOnlyList<BelowCostRow>> BelowCostAsync(DateOnly from,
        DateOnly to, CancellationToken ct)
    {
        Require("report.view");
        var conn = await _uow.ConnectionAsync(ct);
        return (await conn.QueryAsync<BelowCostRow>(new CommandDefinition(
            """
            SELECT id AS Id, invoice_no AS InvoiceNo, truck_reg AS TruckReg,
                   customer_name AS CustomerName, product_code AS ProductCode,
                   loaded_at AS LoadedAt, litres AS Litres, unit_price AS UnitPrice,
                   unit_cost AS UnitCost, margin_per_litre AS MarginPerLitre,
                   margin AS Margin
              FROM v_bulk_sales_below_cost
             WHERE loaded_at >= @from::date AND loaded_at < (@to::date + 1)
               AND fn_station_scope_ok(site_id)
             ORDER BY margin ASC
            """,
            new { from, to },
            transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }


    /// <summary>
    /// Open the depot for the day.
    ///
    /// Dips first, before anything can be loaded out, for the same reason a
    /// station dips before assigning nozzles: the closing variance is measured
    /// against these numbers, and a day opened without them can be closed with
    /// any figure at all.
    /// </summary>
    public async Task<Guid> OpenDayAsync(OpenDepotDay r, CancellationToken ct)
    {
        Require("shift.open");
        if (r.Dips.Count == 0)
            throw new DomainException("DIPS_REQUIRED",
                "Dip every tank before opening. The closing variance is measured "
                + "against these.");

        var conn = await _uow.ConnectionAsync(ct);
        try
        {
            return await conn.ExecuteScalarAsync<Guid>(new CommandDefinition(
                "SELECT fn_open_depot_day(@site, @actor, @dips::jsonb, NULL, @label)",
                new
                {
                    site = r.SiteId,
                    actor = _user.StaffId,
                    label = string.IsNullOrWhiteSpace(r.Label) ? "DAY" : r.Label.Trim().ToUpperInvariant(),
                    dips = JsonSerializer.Serialize(r.Dips.Select(d => new
                    {
                        tank_id = d.TankId,
                        product_litres = d.ProductLitres,
                        water_litres = d.WaterLitres,
                        dip_mm = d.DipMm,
                        water_dip_mm = d.WaterDipMm,
                    })),
                },
                transaction: _uow.Transaction, cancellationToken: ct));
        }
        catch (PostgresException ex) { throw PostgresErrors.Translate(ex); }
    }

    /// <summary>
    /// Close the depot day.
    ///
    /// Runs the real close inside a SAVEPOINT when previewing, so an operator
    /// can see what the database WOULD say without committing anything. A
    /// preview computed by different code from the commit is a preview that
    /// eventually disagrees with it.
    /// </summary>
    public async Task<JsonDocument> CloseDayAsync(Guid shiftId, CloseDepotDay r,
                                                  bool preview, CancellationToken ct)
    {
        Require("shift.close");
        var conn = await _uow.ConnectionAsync(ct);

        var payload = JsonSerializer.Serialize(r.Dips.Select(d => new
        {
            tank_id = d.TankId,
            product_litres = d.ProductLitres,
            water_litres = d.WaterLitres,
            dip_mm = d.DipMm,
            water_dip_mm = d.WaterDipMm,
            variance_reason = d.VarianceReason,
        }));

        if (preview)
            await conn.ExecuteAsync(new CommandDefinition(
                "SAVEPOINT depot_close_preview",
                transaction: _uow.Transaction, cancellationToken: ct));

        try
        {
            var json = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
                "SELECT fn_close_depot_day(@shift, @actor, @dips::jsonb, "
                + "@reason::close_reason, @note)::text",
                new
                {
                    shift = shiftId, actor = _user.StaffId, dips = payload,
                    reason = r.Reason, note = r.Note
                },
                transaction: _uow.Transaction, cancellationToken: ct));

            if (preview)
                await conn.ExecuteAsync(new CommandDefinition(
                    "ROLLBACK TO SAVEPOINT depot_close_preview",
                    transaction: _uow.Transaction, cancellationToken: ct));

            return JsonDocument.Parse(json ?? "{}");
        }
        catch (PostgresException ex)
        {
            if (preview)
                await conn.ExecuteAsync(new CommandDefinition(
                    "ROLLBACK TO SAVEPOINT depot_close_preview",
                    transaction: _uow.Transaction, cancellationToken: ct));
            throw PostgresErrors.Translate(ex);
        }
    }

    public async Task<DepotDayRow?> CurrentDayAsync(Guid siteId, CancellationToken ct)
    {
        // It had no check at all: any signed-in user could read a depot's
        // revenue, cost and margin (audit of 16 Dec 2026, item 5).
        if (!_user.Can("report.view") && !_user.Can("shift.open"))
            throw new DomainException("FORBIDDEN", "This needs report.view or shift.open.", 403);
        var conn = await _uow.ConnectionAsync(ct);
        await StationScope.RequireSiteAsync(conn, _uow, siteId, ct);
        return await conn.QuerySingleOrDefaultAsync<DepotDayRow>(new CommandDefinition(
            """
            SELECT shift_id AS ShiftId, business_date AS BusinessDate, state AS State,
                   opened_at AS OpenedAt, closed_at AS ClosedAt, loads AS Loads,
                   litres_out AS LitresOut, revenue AS Revenue,
                   CASE WHEN @seesCost THEN cost END AS Cost,
                   CASE WHEN @seesCost THEN margin END AS Margin,
                   loads_below_cost AS LoadsBelowCost,
                   transfers_out AS TransfersOut, transfer_litres AS TransferLitres,
                   deliveries_in AS DeliveriesIn, delivered_litres AS DeliveredLitres,
                   label AS Label
              FROM v_depot_day_activity
             WHERE site_id = @site AND state = 'OPEN'
             ORDER BY opened_at DESC LIMIT 1
            """,
            new { site = siteId, seesCost = SeesCost },
            transaction: _uow.Transaction, cancellationToken: ct));
    }

    public async Task<IReadOnlyList<DepotDayRow>> DayHistoryAsync(Guid siteId, int days,
                                                                  CancellationToken ct)
    {
        // Depot trading figures: it had no permission check of its own, so any signed-in
        // user in the company could read it.
        if (!_user.Can("report.view") && !_user.Can("shift.open"))
            throw new DomainException("FORBIDDEN", "This needs report.view or shift.open.", 403);

        var conn = await _uow.ConnectionAsync(ct);
        await StationScope.RequireSiteAsync(conn, _uow, siteId, ct);
        return (await conn.QueryAsync<DepotDayRow>(new CommandDefinition(
            """
            SELECT shift_id AS ShiftId, business_date AS BusinessDate, state AS State,
                   opened_at AS OpenedAt, closed_at AS ClosedAt, loads AS Loads,
                   litres_out AS LitresOut, revenue AS Revenue,
                   CASE WHEN @seesCost THEN cost END AS Cost,
                   CASE WHEN @seesCost THEN margin END AS Margin,
                   loads_below_cost AS LoadsBelowCost,
                   transfers_out AS TransfersOut, transfer_litres AS TransferLitres,
                   deliveries_in AS DeliveriesIn, delivered_litres AS DeliveredLitres,
                   label AS Label
              FROM v_depot_day_activity
             WHERE site_id = @site
               AND business_date > current_date - @days
             ORDER BY business_date DESC, opened_at DESC
            """,
            new { site = siteId, days, seesCost = SeesCost },
            transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }

    /// <summary>Dapper target: class with settable properties.</summary>
    internal sealed class TankCostContext
    {
        public Guid SiteId { get; set; }
        public Guid ProductId { get; set; }
        public decimal UnitCost { get; set; }
        public decimal Available { get; set; }
        public string TankCode { get; set; } = "";
    }

    /// <summary>
    /// Cost, and the margin that gives it away, go only to report.view: a
    /// supervisor loading trucks needs the price, not what the fuel cost
    /// (audit of 16 Dec 2026, item 5). belowCost still tells them a price is
    /// under cost -- that is the control, and it does not say by how much.
    /// </summary>
    private bool SeesCost => _user.Can("report.view");

    private void Require(string permission)
    {
        if (!_user.IsAuthenticated)
            throw new DomainException("UNAUTHENTICATED", "Sign in to continue.", 401);
        if (!_user.Can(permission))
            throw new DomainException("FORBIDDEN",
                string.IsNullOrEmpty(_user.Role)
                    ? "Your session does not carry a role, so nothing can be authorised."
                    : $"A {_user.Role.ToLowerInvariant()} cannot do that.", 403);
    }
}

public static class DepotEndpoints
{
    public static void MapDepot(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api/depot").RequireAuthorization();

        g.MapGet("/bulk-sales", async (DateOnly from, DateOnly to, Guid? site, DepotService s,
                                       CancellationToken ct) =>
            Results.Ok(await s.BulkSalesAsync(from, to, site, ct)));

        g.MapPost("/bulk-sales", async (RecordBulkSale r, DepotService s,
                                        CancellationToken ct) =>
            Results.Ok(await s.RecordBulkSaleAsync(r, ct)));

        g.MapGet("/transfers", async (int? days, DepotService s, CancellationToken ct) =>
            Results.Ok(await s.TransfersAsync(days ?? 60, ct)));

        g.MapPost("/transfers", async (RecordTransfer r, DepotService s,
                                       CancellationToken ct) =>
            Results.Ok(new { transferId = await s.TransferAsync(r, ct) }));

        g.MapGet("/performance", async (DateOnly from, DateOnly to, DepotService s,
                                        CancellationToken ct) =>
            Results.Ok(await s.PerformanceAsync(from, to, ct)));


        g.MapGet("/day/current", async (Guid site, DepotService s, CancellationToken ct) =>
        {
            var day = await s.CurrentDayAsync(site, ct);
            return day is null ? Results.NoContent() : Results.Ok(day);
        });

        g.MapGet("/day/history", async (Guid site, int? days, DepotService s,
                                        CancellationToken ct) =>
            Results.Ok(await s.DayHistoryAsync(site, days ?? 30, ct)));

        g.MapPost("/day/open", async (OpenDepotDay r, DepotService s, CancellationToken ct) =>
            Results.Ok(new { shiftId = await s.OpenDayAsync(r, ct) }));

        g.MapPost("/day/{id:guid}/close", async (Guid id, CloseDepotDay r, bool? preview,
                                                 DepotService s, CancellationToken ct) =>
            Results.Ok(await s.CloseDayAsync(id, r, preview ?? false, ct)));

        g.MapGet("/floor-prices", async (DepotService s, CancellationToken ct) => Results.Ok(await s.FloorPricesAsync(ct)));
        g.MapPost("/floor-prices", async (SetFloorPrice r, DepotService s, CancellationToken ct) =>
            Results.Ok(new { floorPriceId = await s.SetFloorPriceAsync(r, ct) }));
        g.MapGet("/price-requests", async (string? status, DepotService s, CancellationToken ct) =>
            Results.Ok(await s.PriceRequestsAsync(status, ct)));
        g.MapPost("/price-requests", async (RequestPrice r, DepotService s, CancellationToken ct) =>
            Results.Ok(new { priceRequestId = await s.RequestPriceAsync(r, ct) }));
        g.MapPost("/price-requests/{id:guid}/decide", async (Guid id, DecidePrice r, DepotService s, CancellationToken ct) =>
        {
            await s.DecidePriceAsync(id, r, ct);
            return Results.Ok(new { decided = true });
        });

        g.MapGet("/below-cost", async (DateOnly from, DateOnly to, DepotService s,
                                       CancellationToken ct) =>
            Results.Ok(await s.BelowCostAsync(from, to, ct)));
    }
}
