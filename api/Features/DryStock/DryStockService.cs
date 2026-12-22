using Dapper;
using Fcms.Api.Common;
using Fcms.Api.Infrastructure;
using Npgsql;

namespace Fcms.Api.Features.DryStock;

/// <summary>Dapper target: a class with settable properties, so Dapper
/// assigns column by column instead of matching a whole constructor.
/// See docs/DAPPER.md for why that matters.</summary>
public sealed class DryItemView
{
    public Guid ItemId { get; set; }
    public string Sku { get; set; } = "";
    public string Name { get; set; } = "";
    public string Category { get; set; } = "";
    public string SellUnit { get; set; } = "";
    public decimal OnHand { get; set; }
    public decimal ReorderLevel { get; set; }
    public bool NeedsReorder { get; set; }
    public decimal? UnitPrice { get; set; }
    public bool IsCylinder { get; set; }
    public string? CylinderState { get; set; }
    public Guid? ExchangePairId { get; set; }
    /// <summary>Sold at the site since the business month began.</summary>
    public decimal SoldThisMonth { get; set; }
    /// <summary>What those sales were rung up at.</summary>
    public decimal SoldValueThisMonth { get; set; }
}

public record DrySaleLineInput(Guid ItemId, decimal Qty, Guid? ExchangeInItemId);

public record RecordDrySale(Guid SellerId, string? ReceiptNo, string? CustomerRef,
    List<DrySaleLineInput> Lines);

/// <summary>Dapper target: a class with settable properties, so Dapper
/// assigns column by column instead of matching a whole constructor.
/// See docs/DAPPER.md for why that matters.</summary>
public sealed class DrySaleView
{
    public Guid Id { get; set; }
    /// <summary>Who sold it. The close needs a cash-up for everyone who sold.</summary>
    public Guid SellerId { get; set; }
    public string SellerName { get; set; } = "";
    public string? ReceiptNo { get; set; }
    public decimal TotalAmount { get; set; }
    public DateTime RecordedAt { get; set; }
}

/// <summary>A new shop or lubricant item, with its first selling price.</summary>
/// <param name="Sku">The shelf code, unique within the company.</param>
/// <param name="Name">What it is called on the shelf and on a receipt.</param>
/// <param name="Category">
/// LUBRICANT, SHOP, TYRE, ACCESSORY or SERVICE. LPG is refused here: a
/// cylinder is a full/empty pair with a deposit and needs its own form.
/// </param>
/// <param name="SellUnit">EACH, CARTON, LITRE, KG, PAIR or SET.</param>
/// <param name="ReorderLevel">
/// The count at which it needs ordering. Zero means no reminder.
/// </param>
/// <param name="UnitPrice">
/// The first selling price, optional. Stored as a price row rather than a
/// column, so a sale is valued at the price in force when it was rung up.
/// </param>
public record CreateDryItem(string Sku, string Name, string Category, string SellUnit,
    decimal ReorderLevel, decimal? UnitPrice);

public record ReceiveStock(Guid ItemId, decimal Qty, decimal? UnitCost, string? Note);

public record AdjustStock(Guid ItemId, decimal Qty, string Kind, string Note);

/// <summary>(1270) Shop stock given to a named person for a shift.</summary>
public record IssueDryStock(Guid ShiftId, Guid HolderId, string Place, Guid? NozzleId, Guid ItemId, decimal Qty);
public record CountCustody(decimal CountedQty);
public record DecideWriteoff(bool Approve, string? Note);

/// <summary>Dapper target: class with settable properties. See docs/DAPPER.md.</summary>
public sealed class DryCustodyRow
{
    public Guid Id { get; set; }
    public Guid HolderId { get; set; }
    public string HolderName { get; set; } = "";
    public string Place { get; set; } = "";
    public string? NozzleCode { get; set; }
    public Guid ItemId { get; set; }
    public string ItemName { get; set; } = "";
    public decimal IssuedQty { get; set; }
    public decimal SoldQty { get; set; }
    public decimal? CountedQty { get; set; }
    public decimal? ShortQty { get; set; }
    public decimal? Charged { get; set; }
    public string? CountedByName { get; set; }
    public DateTime? CountedAt { get; set; }
}

/// <summary>Dapper target: class with settable properties. See docs/DAPPER.md.</summary>
public sealed class DryWriteoffRow
{
    public Guid Id { get; set; }
    public string SiteName { get; set; } = "";
    public string ItemName { get; set; } = "";
    public string Kind { get; set; } = "";
    public decimal Qty { get; set; }
    public decimal ValueAtCost { get; set; }
    public string Reason { get; set; } = "";
    public string RequestedByName { get; set; } = "";
    public DateTime RequestedAt { get; set; }
    public string Status { get; set; } = "";
    public string? DecidedByName { get; set; }
    public DateTime? DecidedAt { get; set; }
    public string? DecisionNote { get; set; }
}

public sealed class DryStockService
{
    private readonly IUnitOfWork _uow;
    private readonly ICurrentUser _user;

    public DryStockService(IUnitOfWork uow, ICurrentUser user) => (_uow, _user) = (uow, user);

    private static readonly HashSet<string> AdjustKinds = new(StringComparer.OrdinalIgnoreCase)
        { "DAMAGE_OUT", "EXPIRY_OUT", "OWN_USE_OUT", "CUSTOMER_RETURN_IN",
          "TRANSFER_IN", "TRANSFER_OUT" };

    private static readonly HashSet<string> CompanyWide =
        new(StringComparer.OrdinalIgnoreCase) { "HEAD_OFFICE", "AUDITOR", "SYSTEM_ADMIN" };

    /// <summary>Shop and lubricant items, with one site's stock and price. A
    /// station sees its own; head office names the site (it holds no stock, so
    /// its own site read 0 of everything with no prices).</summary>
    public async Task<IReadOnlyList<DryItemView>> ItemsAsync(string? category, Guid? siteId,
                                                             CancellationToken ct)
    {
        var conn = await _uow.ConnectionAsync(ct);
        return (await conn.QueryAsync<DryItemView>(new CommandDefinition(
            """
            SELECT i.id AS ItemId, i.sku, i.name, i.category, i.sell_unit AS SellUnit,
                   COALESCE(oh.on_hand, 0) AS OnHand,
                   i.reorder_level AS ReorderLevel,
                   COALESCE(oh.on_hand, 0) <= i.reorder_level AND i.is_sellable AS NeedsReorder,
                   pr.unit_price AS UnitPrice,
                   i.is_cylinder AS IsCylinder, i.cylinder_state AS CylinderState,
                   i.exchange_pair_id AS ExchangePairId,
                   -- The screen had "sold" fixed at 0, so Sales Value always read UGX 0.
                   COALESCE(sm.qty, 0)   AS SoldThisMonth,
                   COALESCE(sm.value, 0) AS SoldValueThisMonth
              FROM dry_item i
              LEFT JOIN v_dry_stock_on_hand oh
                     ON oh.item_id = i.id AND oh.site_id = @site
              LEFT JOIN LATERAL (
                SELECT unit_price FROM dry_price
                 WHERE item_id = i.id AND site_id = @site AND effective_from <= now()
                 ORDER BY effective_from DESC LIMIT 1) pr ON TRUE
              LEFT JOIN LATERAL (
                SELECT SUM(m.qty) AS qty, SUM(m.qty * COALESCE(m.unit_price, 0)) AS value
                  FROM dry_movement m
                 WHERE m.item_id = i.id AND m.site_id = @site AND m.kind = 'SALE_OUT'
                   AND fn_business_date(m.site_id, m.occurred_at)
                       >= date_trunc('month', fn_business_date(m.site_id, now()))::date) sm ON TRUE
             WHERE i.is_active
               AND (@category::text IS NULL OR i.category = @category)
             ORDER BY i.category, i.name
            """,
            new { site = CompanyWide.Contains(_user.Role) && siteId is Guid g ? g : _user.SiteId, category },
            transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }

    /// <summary>
    /// An item's stock card at one site: each movement in time order, the
    /// quantity on hand after it (opening balance included, so it ends at the
    /// on-hand figure the list shows), and the shift it happened in.
    /// </summary>
    public async Task<IReadOnlyList<DryCardLine>> CardAsync(Guid itemId, Guid? siteId, int days, CancellationToken ct)
    {
        // Who keeps or reports on the shop's stock.
        if (!_user.Can("report.view")) Require("dry_stock.manage");
        var conn = await _uow.ConnectionAsync(ct);
        var site = CompanyWide.Contains(_user.Role) && siteId is Guid g ? g : _user.SiteId;
        return (await conn.QueryAsync<DryCardLine>(new CommandDefinition(
            """
            WITH run AS (
              SELECT fn_business_date(m.site_id, m.occurred_at)::text AS business_date,
                     m.occurred_at, m.kind::text AS kind, m.signed_qty AS qty,
                     SUM(m.signed_qty) OVER (ORDER BY m.occurred_at, m.id) AS on_hand_after,
                     m.unit_price, m.unit_cost, m.shift_id, m.note
                FROM dry_movement m
               WHERE m.item_id = @itemId AND m.site_id = @site
            ), since AS (SELECT now() - (@days || ' days')::interval AS t)
            SELECT business_date AS BusinessDate, occurred_at AS OccurredAt, kind::text AS Kind, qty AS Qty,
                   on_hand_after AS OnHandAfter, unit_price AS UnitPrice, unit_cost AS UnitCost,
                   shift_id AS ShiftId, note AS Note
              FROM run, since WHERE run.occurred_at > since.t
            UNION ALL
            -- What was on hand when the period began: a card that starts at
            -- zero would not end at the on-hand figure.
            SELECT fn_business_date(@site, since.t)::text, since.t, 'BROUGHT_FORWARD', 0,
                   (SELECT r.on_hand_after FROM run r WHERE r.occurred_at <= since.t
                     ORDER BY r.occurred_at DESC LIMIT 1),
                   NULL, NULL, NULL, NULL
              FROM since
             WHERE EXISTS (SELECT 1 FROM run r WHERE r.occurred_at <= since.t)
             ORDER BY 2 DESC
            """, new { itemId, site, days = Math.Clamp(days, 1, 366) },
            transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }

    /// <summary>
    /// Record a shop or lubricant sale.
    ///
    /// SellerId is the attendant or shop hand — the SUBJECT, who does not sign
    /// in. The supervisor recording it is the AUTHOR. The sale then settles into
    /// that seller's cash-up at close, under the identical balance rule as a
    /// litre of diesel: a bottle of Helix that leaves the shelf must be either
    /// paid for or declared short.
    ///
    /// LPG: naming ExchangeInItemId turns a refill into a full cylinder out AND
    /// an empty cylinder in, so empties become stock you can count rather than a
    /// thing people remember.
    /// </summary>
    public async Task<Guid> RecordSaleAsync(Guid shiftId, RecordDrySale req,
                                            CancellationToken ct)
    {
        Require("dry_sale.record");
        if (req.Lines.Count == 0)
            throw new DomainException("NO_LINES", "A sale needs at least one item.");

        var conn = await _uow.ConnectionAsync(ct);
        try
        {
            var priced = new List<(Guid ItemId, decimal Qty, decimal Price, decimal Amount,
                Guid? ExchangeIn)>();
            decimal total = 0;

            foreach (var line in req.Lines)
            {
                if (line.Qty <= 0)
                    throw new DomainException("INVALID_QTY", "Quantity must be more than zero.");

                // Price from the catalogue, not from the client.
                var price = await conn.ExecuteScalarAsync<decimal>(new CommandDefinition(
                    "SELECT fn_dry_price(@site, @item)",
                    new { site = _user.SiteId, item = line.ItemId },
                    transaction: _uow.Transaction, cancellationToken: ct));

                var amount = Math.Round(line.Qty * price, 2);
                total += amount;
                priced.Add((line.ItemId, line.Qty, price, amount, line.ExchangeInItemId));
            }

            var currency = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
                "SELECT base_currency FROM tenant WHERE id = @t", new { t = _user.TenantId },
                transaction: _uow.Transaction, cancellationToken: ct));

            var saleId = await conn.ExecuteScalarAsync<Guid>(new CommandDefinition(
                """
                INSERT INTO dry_sale
                  (tenant_id, site_id, shift_id, seller_id, receipt_no, customer_ref,
                   total_amount, currency, recorded_by)
                VALUES (@tenant, @site, @shift, @seller, @receipt, @customer,
                        @total, @currency, @actor)
                RETURNING id
                """,
                new
                {
                    tenant = _user.TenantId, site = _user.SiteId, shift = shiftId,
                    seller = req.SellerId, receipt = req.ReceiptNo,
                    customer = req.CustomerRef, total, currency, actor = _user.StaffId
                },
                transaction: _uow.Transaction, cancellationToken: ct));

            foreach (var p in priced)
            {
                var lineId = await conn.ExecuteScalarAsync<Guid>(new CommandDefinition(
                    """
                    INSERT INTO dry_sale_line
                      (tenant_id, sale_id, item_id, qty, unit_price, line_amount,
                       exchange_in_item_id)
                    VALUES (@tenant, @sale, @item, @qty, @price, @amount, @exchange)
                    RETURNING id
                    """,
                    new
                    {
                        tenant = _user.TenantId, sale = saleId, item = p.ItemId,
                        qty = p.Qty, price = p.Price, amount = p.Amount,
                        exchange = p.ExchangeIn
                    },
                    transaction: _uow.Transaction, cancellationToken: ct));

                // Stock out. The deferred trigger refuses this at COMMIT if it
                // would take on-hand negative — an unbooked delivery or a
                // miskey, either way it stops at the counter.
                await conn.ExecuteAsync(new CommandDefinition(
                    """
                    INSERT INTO dry_movement
                      (tenant_id, site_id, item_id, shift_id, kind, qty, signed_qty,
                       unit_price, dry_sale_line_id, recorded_by)
                    VALUES (@tenant, @site, @item, @shift, 'SALE_OUT', @qty, -@qty,
                            @price, @line, @actor)
                    """,
                    new
                    {
                        tenant = _user.TenantId, site = _user.SiteId, item = p.ItemId,
                        shift = shiftId, qty = p.Qty, price = p.Price, line = lineId,
                        actor = _user.StaffId
                    },
                    transaction: _uow.Transaction, cancellationToken: ct));

                // The empty cylinder coming back.
                if (p.ExchangeIn is { } emptyId)
                    await conn.ExecuteAsync(new CommandDefinition(
                        """
                        INSERT INTO dry_movement
                          (tenant_id, site_id, item_id, shift_id, kind, qty, signed_qty,
                           dry_sale_line_id, note, recorded_by)
                        VALUES (@tenant, @site, @item, @shift, 'EXCHANGE_IN', @qty, @qty,
                                @line, 'Cylinder exchange', @actor)
                        """,
                        new
                        {
                            tenant = _user.TenantId, site = _user.SiteId, item = emptyId,
                            shift = shiftId, qty = p.Qty, line = lineId, actor = _user.StaffId
                        },
                        transaction: _uow.Transaction, cancellationToken: ct));
            }

            return saleId;
        }
        catch (PostgresException ex) { throw PostgresErrors.Translate(ex); }
    }

    public async Task<IReadOnlyList<DrySaleView>> SalesForShiftAsync(Guid shiftId,
                                                                     CancellationToken ct)
    {
        var conn = await _uow.ConnectionAsync(ct);
        await StationScope.RequireShiftAsync(conn, _uow, shiftId, ct);
        return (await conn.QueryAsync<DrySaleView>(new CommandDefinition(
            """
            SELECT ds.id, ds.seller_id AS SellerId, st.full_name AS SellerName, ds.receipt_no AS ReceiptNo,
                   ds.total_amount AS TotalAmount, ds.recorded_at AS RecordedAt
              FROM dry_sale ds JOIN staff st ON st.id = ds.seller_id
             WHERE ds.shift_id = @shift ORDER BY ds.recorded_at DESC
            """,
            new { shift = shiftId }, transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }

    public async Task ReceiveAsync(ReceiveStock req, CancellationToken ct)
    {
        Require("dry_stock.manage");
        // A negative cost would make stock worth less than nothing and every
        // later sale look like a profit (stress test, 21 Dec 2026).
        if (req.UnitCost is < 0)
            throw new DomainException("INVALID_COST", "A unit cost cannot be negative. Enter what each one cost.");
        var conn = await _uow.ConnectionAsync(ct);
        try
        {
            await conn.ExecuteAsync(new CommandDefinition(
                """
                INSERT INTO dry_movement
                  (tenant_id, site_id, item_id, kind, qty, signed_qty, unit_cost,
                   note, recorded_by)
                VALUES (@tenant, @site, @item, 'PURCHASE_IN', @qty, @qty, @cost,
                        @note, @actor)
                """,
                new
                {
                    tenant = _user.TenantId, site = _user.SiteId, item = req.ItemId,
                    qty = req.Qty, cost = req.UnitCost, note = req.Note, actor = _user.StaffId
                },
                transaction: _uow.Transaction, cancellationToken: ct));
        }
        catch (PostgresException ex) { throw PostgresErrors.Translate(ex); }
    }

    /// <summary>
    /// Write-offs and transfers. The schema requires a note on anything that
    /// removes stock without a sale, because that is money leaving the business
    /// and it needs a name against it.
    /// </summary>
    /// <returns>True when it posted; false when it waits for head office (a write-off).</returns>
    public async Task<bool> AdjustAsync(AdjustStock req, CancellationToken ct)
    {
        Require("dry_stock.manage");
        if (!AdjustKinds.Contains(req.Kind))
            throw new DomainException("INVALID_KIND",
                $"'{req.Kind}' is not an adjustment. Use one of: {string.Join(", ", AdjustKinds)}");
        if ((req.Note ?? "").Trim().Length < 5)
            throw new DomainException("REASON_REQUIRED",
                "Say what happened to it. Stock does not leave a station by itself.");

        var conn = await _uow.ConnectionAsync(ct);
        // (1270) A write-off waits for head office's accountant.
        if (WriteOffKinds.Contains(req.Kind))
        {
            try
            {
                await conn.ExecuteAsync(new CommandDefinition(
                    "SELECT fn_request_dry_writeoff(@site, @item, @kind, @qty, @note, @actor)",
                    new { site = _user.SiteId, item = req.ItemId, kind = req.Kind.ToUpperInvariant(),
                          qty = req.Qty, note = req.Note!.Trim(), actor = _user.StaffId },
                    transaction: _uow.Transaction, cancellationToken: ct));
                return false;
            }
            catch (PostgresException ex) { throw PostgresErrors.Translate(ex); }
        }
        try
        {
            await conn.ExecuteAsync(new CommandDefinition(
                """
                INSERT INTO dry_movement
                  (tenant_id, site_id, item_id, kind, qty, signed_qty, note, recorded_by)
                VALUES (@tenant, @site, @item, @kind::dry_movement_kind, @qty,
                        @qty * fn_dry_sign(@kind::dry_movement_kind), @note, @actor)
                """,
                new
                {
                    tenant = _user.TenantId, site = _user.SiteId, item = req.ItemId,
                    kind = req.Kind.ToUpperInvariant(), qty = req.Qty,
                    note = req.Note!.Trim(), actor = _user.StaffId
                },
                transaction: _uow.Transaction, cancellationToken: ct));
            return true;
        }
        catch (PostgresException ex) { throw PostgresErrors.Translate(ex); }
    }

    private static readonly HashSet<string> WriteOffKinds = new(StringComparer.OrdinalIgnoreCase)
        { "DAMAGE_OUT", "EXPIRY_OUT", "OWN_USE_OUT" };

    // === (1270) WHO HOLDS THE SHOP STOCK THIS SHIFT ==========================

    public async Task<IReadOnlyList<DryCustodyRow>> CustodyAsync(Guid shiftId, CancellationToken ct)
    {
        if (!_user.Can("report.view") && !_user.Can("shift.open") && !_user.Can("dry_sale.record"))
            throw new DomainException("FORBIDDEN", "You cannot see this shift's shop stock.", 403);
        var conn = await _uow.ConnectionAsync(ct);
        return (await conn.QueryAsync<DryCustodyRow>(new CommandDefinition(
            """
            SELECT c.id AS Id, c.holder_id AS HolderId, h.full_name AS HolderName, c.place AS Place,
                   n.code AS NozzleCode, c.item_id AS ItemId, i.name AS ItemName, c.issued_qty AS IssuedQty,
                   COALESCE(c.sold_qty, fn_dry_sold_by(c.shift_id, c.holder_id, c.item_id)) AS SoldQty,
                   c.counted_qty AS CountedQty, c.short_qty AS ShortQty, c.charged AS Charged,
                   cb.full_name AS CountedByName, c.counted_at AS CountedAt
              FROM dry_custody c JOIN staff h ON h.id = c.holder_id JOIN dry_item i ON i.id = c.item_id
              LEFT JOIN nozzle n ON n.id = c.nozzle_id LEFT JOIN staff cb ON cb.id = c.counted_by
             WHERE c.shift_id = @shift AND fn_station_scope_ok(c.site_id)
             ORDER BY c.place, h.full_name, i.name
            """, new { shift = shiftId }, transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }

    public async Task<Guid> IssueAsync(IssueDryStock r, CancellationToken ct)
    {
        Require("shift.open");
        if (r.Qty <= 0) throw new DomainException("INVALID_QUANTITY", "Give out more than zero.");
        var place = (r.Place ?? "").ToUpperInvariant();
        if (place is not ("NOZZLE_DISPLAY" or "SHOP"))
            throw new DomainException("INVALID_PLACE", "NOZZLE_DISPLAY or SHOP.");
        var conn = await _uow.ConnectionAsync(ct);
        try
        {
            return await conn.ExecuteScalarAsync<Guid>(new CommandDefinition(
                "SELECT fn_issue_dry(@shift, @holder, @place, @nozzle, @item, @qty, @actor)",
                new { shift = r.ShiftId, holder = r.HolderId, place, nozzle = r.NozzleId, item = r.ItemId,
                      qty = r.Qty, actor = _user.StaffId },
                transaction: _uow.Transaction, cancellationToken: ct));
        }
        catch (PostgresException ex) { throw PostgresErrors.Translate(ex); }
    }

    public async Task<object> CountCustodyAsync(Guid id, decimal counted, CancellationToken ct)
    {
        Require("shift.close");
        var conn = await _uow.ConnectionAsync(ct);
        try
        {
            var raw = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
                "SELECT fn_count_dry_custody(@id, @counted, @actor)::text",
                new { id, counted, actor = _user.StaffId },
                transaction: _uow.Transaction, cancellationToken: ct));
            return System.Text.Json.JsonDocument.Parse(raw ?? "{}").RootElement.Clone();
        }
        catch (PostgresException ex) { throw PostgresErrors.Translate(ex); }
    }

    // === (1270) WRITE-OFFS WAITING FOR HEAD OFFICE'S ACCOUNTANT ==============

    public async Task<IReadOnlyList<DryWriteoffRow>> WriteoffsAsync(string? status, CancellationToken ct)
    {
        if (!_user.Can("report.view")) Require("dry_stock.manage");
        var conn = await _uow.ConnectionAsync(ct);
        return (await conn.QueryAsync<DryWriteoffRow>(new CommandDefinition(
            """
            SELECT w.id AS Id, si.name AS SiteName, i.name AS ItemName, w.kind::text AS Kind, w.qty AS Qty,
                   round(w.qty * COALESCE(fn_dry_avg_cost(w.item_id, w.site_id, now()), 0), 2) AS ValueAtCost,
                   w.reason AS Reason, rq.full_name AS RequestedByName, w.requested_at AS RequestedAt,
                   w.status AS Status, d.full_name AS DecidedByName, w.decided_at AS DecidedAt, w.decision_note AS DecisionNote
              FROM dry_writeoff w JOIN site si ON si.id = w.site_id JOIN dry_item i ON i.id = w.item_id
              JOIN staff rq ON rq.id = w.requested_by LEFT JOIN staff d ON d.id = w.decided_by
             WHERE fn_station_scope_ok(w.site_id) AND (@status::text IS NULL OR w.status = @status)
               AND w.requested_at > now() - interval '90 days'
             ORDER BY w.requested_at DESC
            """, new { status = string.IsNullOrWhiteSpace(status) ? null : status.ToUpperInvariant() },
            transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }

    public async Task DecideWriteoffAsync(Guid id, bool approve, string? note, CancellationToken ct)
    {
        Require("report.view");   // and the database: head office's accountant only
        var conn = await _uow.ConnectionAsync(ct);
        try
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "SELECT fn_decide_dry_writeoff(@id, @approve, @note, @actor)",
                new { id, approve, note, actor = _user.StaffId },
                transaction: _uow.Transaction, cancellationToken: ct));
        }
        catch (PostgresException ex) { throw PostgresErrors.Translate(ex); }
    }

    private static readonly string[] Categories =
        { "LUBRICANT", "LPG", "SHOP", "TYRE", "ACCESSORY", "SERVICE" };
    private static readonly string[] SellUnits =
        { "EACH", "CARTON", "LITRE", "KG", "PAIR", "SET" };

    /// <summary>
    /// Create an item. Stock starts at ZERO -- it arrives through a receive, so
    /// every unit on the shelf has a movement behind it. An item created with
    /// an opening quantity typed in would be stock nobody can account for.
    ///
    /// The price is a dry_price row, not a column, because prices change and
    /// a sale must be valued at the price in force when it was rung up.
    /// Cylinders are not created here: an LPG cylinder is a full/empty pair
    /// with a deposit, which needs its own form.
    /// </summary>
    public async Task<Guid> CreateItemAsync(CreateDryItem req, CancellationToken ct)
    {
        Require("dry_stock.manage");

        var category = req.Category.ToUpperInvariant();
        var unit = req.SellUnit.ToUpperInvariant();
        if (!Categories.Contains(category))
            throw new DomainException("UNKNOWN_CATEGORY",
                $"Category must be one of {string.Join(", ", Categories)}.", 422);
        if (!SellUnits.Contains(unit))
            throw new DomainException("UNKNOWN_UNIT",
                $"Sell unit must be one of {string.Join(", ", SellUnits)}.", 422);
        if (string.IsNullOrWhiteSpace(req.Sku) || string.IsNullOrWhiteSpace(req.Name))
            throw new DomainException("MISSING_FIELDS", "An item needs a SKU and a name.", 422);
        if (category == "LPG")
            throw new DomainException("CYLINDER_NEEDS_ITS_OWN_FORM",
                "An LPG cylinder is a full/empty pair with a deposit, so it is not "
                + "created as a single item here.", 422);

        var conn = await _uow.ConnectionAsync(ct);
        try
        {
            var id = await conn.ExecuteScalarAsync<Guid>(new CommandDefinition(
                """
                INSERT INTO dry_item (tenant_id, sku, name, category, sell_unit, reorder_level)
                VALUES (@tenant, @sku, @name, @category, @unit, @reorder)
                RETURNING id
                """,
                new
                {
                    tenant = _user.TenantId, sku = req.Sku.Trim().ToUpperInvariant(),
                    name = req.Name.Trim(), category, unit, reorder = req.ReorderLevel,
                },
                transaction: _uow.Transaction, cancellationToken: ct));

            if (req.UnitPrice is > 0)
                await conn.ExecuteAsync(new CommandDefinition(
                    """
                    INSERT INTO dry_price (tenant_id, site_id, item_id, unit_price, effective_from, set_by)
                    VALUES (@tenant, @site, @id, @price, now(), @actor)
                    """,
                    new { tenant = _user.TenantId, site = _user.SiteId, id, price = req.UnitPrice, actor = _user.StaffId },
                    transaction: _uow.Transaction, cancellationToken: ct));

            return id;
        }
        catch (PostgresException ex) { throw PostgresErrors.Translate(ex); }
    }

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

public static class DryStockEndpoints
{
    public static void MapDryStock(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api/dry-stock").RequireAuthorization();

        g.MapGet("/items", async (string? category, Guid? siteId, DryStockService s, CancellationToken ct) =>
            Results.Ok(await s.ItemsAsync(category, siteId, ct)));

        g.MapGet("/items/{id:guid}/card", async (Guid id, Guid? siteId, int? days, DryStockService s, CancellationToken ct) =>
            Results.Ok(await s.CardAsync(id, siteId, days ?? 90, ct)));
        g.MapPost("/shifts/{shiftId:guid}/sales",
            async (Guid shiftId, RecordDrySale req, DryStockService s, CancellationToken ct) =>
                Results.Ok(new { drySaleId = await s.RecordSaleAsync(shiftId, req, ct) }));

        g.MapGet("/shifts/{shiftId:guid}/sales",
            async (Guid shiftId, DryStockService s, CancellationToken ct) =>
                Results.Ok(await s.SalesForShiftAsync(shiftId, ct)));

        g.MapPost("/items", async (CreateDryItem req, DryStockService s, CancellationToken ct) =>
            Results.Ok(new { itemId = await s.CreateItemAsync(req, ct) }));

        g.MapPost("/receive", async (ReceiveStock req, DryStockService s, CancellationToken ct) =>
        {
            await s.ReceiveAsync(req, ct);
            return Results.Ok(new { received = true });
        });

        g.MapPost("/adjust", async (AdjustStock req, DryStockService s, CancellationToken ct) =>
        {
            var posted = await s.AdjustAsync(req, ct);
            return Results.Ok(new { adjusted = posted, waitsForHeadOffice = !posted });
        });

        g.MapGet("/shifts/{shiftId:guid}/custody", async (Guid shiftId, DryStockService s, CancellationToken ct) =>
            Results.Ok(await s.CustodyAsync(shiftId, ct)));
        g.MapPost("/custody", async (IssueDryStock r, DryStockService s, CancellationToken ct) =>
            Results.Ok(new { custodyId = await s.IssueAsync(r, ct) }));
        g.MapPost("/custody/{id:guid}/count", async (Guid id, CountCustody r, DryStockService s, CancellationToken ct) =>
            Results.Ok(await s.CountCustodyAsync(id, r.CountedQty, ct)));
        g.MapGet("/writeoffs", async (string? status, DryStockService s, CancellationToken ct) =>
            Results.Ok(await s.WriteoffsAsync(status, ct)));
        g.MapPost("/writeoffs/{id:guid}/decide", async (Guid id, DecideWriteoff r, DryStockService s, CancellationToken ct) =>
        {
            await s.DecideWriteoffAsync(id, r.Approve, r.Note, ct);
            return Results.Ok(new { decided = true });
        });
    }
}

/// <summary>One movement on an item's stock card, and what was on hand after it.</summary>
public sealed class DryCardLine
{
    public string BusinessDate { get; set; } = "";
    public DateTime OccurredAt { get; set; }
    public string Kind { get; set; } = "";
    public decimal Qty { get; set; }
    public decimal OnHandAfter { get; set; }
    public decimal? UnitPrice { get; set; }
    public decimal? UnitCost { get; set; }
    public Guid? ShiftId { get; set; }
    public string? Note { get; set; }
}
