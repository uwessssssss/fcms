using Dapper;
using Fcms.Api.Common;
using Fcms.Api.Infrastructure;
using Npgsql;

namespace Fcms.Api.Features.Deliveries;

public record DeliveryLineInput(Guid TankId, decimal LoadedLitres, decimal? UnitCost);

/// <summary>A delivery arriving. TransporterId (840) chooses from the company's list; its name is written too.</summary>
public record CreateDelivery(Guid? SupplierId, string DeliveryNoteNo, string? InvoiceNo,
    string? Depot, string? Transporter, string? TruckReg, string? DriverName,
    string[]? SealNumbers, List<DeliveryLineInput> Lines, Guid? TransporterId = null);

/// <summary>A transporter to add to the list.</summary>
public record NewTransporter(string Name, string? Phone);

/// <summary>
/// One tank's decant: the dips either side, in LITRES.
///
/// This was the one dip in the system still taken in millimetres. Migration 190
/// moved every other dip to litres; delivery receiving was missed, so the
/// received figure -- after minus before -- went through fn_dip_to_litres and
/// the straight-line calibration chart. On a cylindrical tank a straight line
/// is wrong at both ends, which is exactly where a pre-delivery and a
/// post-delivery dip sit. And received litres is what a shortfall claim against
/// a transporter rests on, so the error became a dispute with a supplier.
///
/// Millimetres stay as an optional fallback for a station that only records
/// the stick. Litres win when both are given.
/// </summary>
public record DecantLine(Guid TankId, decimal? LitresBefore, decimal? LitresAfter,
    decimal RejectedLitres, string? RejectionReason,
    decimal? DipBeforeMm = null, decimal? DipAfterMm = null,
    // (810) Sold from this tank while the truck offloaded: in the tank, and out
    // again before the second dip. Received = after - before + this.
    decimal SoldDuringLitres = 0);

public record ReceiveDelivery(bool SealsIntact, string? SealPhotoUrl,
    List<DecantLine> Lines);

/// <summary>(1160) A manager's approval of a received truck. Note: needed when
/// the truck is short or over beyond the company's transit tolerance.</summary>
public record ApproveDelivery(string? Note);

/// <summary>Dapper target: a class with settable properties, so Dapper
/// assigns column by column instead of matching a whole constructor.
/// See docs/DAPPER.md for why that matters.</summary>
public sealed class DeliveryView
{
    public Guid Id { get; set; }
    public string DeliveryNoteNo { get; set; } = "";
    public string? SupplierName { get; set; }
    public string? TruckReg { get; set; }
    public string Status { get; set; } = "";
    public bool? SealsIntact { get; set; }
    public DateTime? ArrivedAt { get; set; }
    public DateTime? SettleUntil { get; set; }
    public decimal LoadedLitres { get; set; }
    public decimal? ReceivedLitres { get; set; }
    public decimal? TransitVariance { get; set; }
    /// <summary>(1160) When a manager approved the received truck; null while it waits.</summary>
    public DateTime? ApprovedAt { get; set; }
    public string? ApprovedByName { get; set; }
    public string? ApprovalNote { get; set; }
    /// <summary>Who dipped it in: they cannot approve it.</summary>
    public Guid? ReceivedBy { get; set; }
}


public sealed class DeliveryService
{
    private readonly IUnitOfWork _uow;
    private readonly ICurrentUser _user;

    public DeliveryService(IUnitOfWork uow, ICurrentUser user) => (_uow, _user) = (uow, user);

    public async Task<Guid> CreateAsync(CreateDelivery req, CancellationToken ct)
    {
        Require("delivery.receive");
        if (req.Lines.Count == 0)
            throw new DomainException("NO_LINES", "A delivery must name at least one tank.");

        var conn = await _uow.ConnectionAsync(ct);
        try
        {
            var id = await conn.ExecuteScalarAsync<Guid>(new CommandDefinition(
                """
                INSERT INTO delivery
                  (tenant_id, site_id, supplier_id, delivery_note_no, invoice_no, depot,
                   transporter, transporter_id, truck_reg, driver_name, seal_numbers, status, arrived_at)
                VALUES (@tenant, @site, @supplier, @note, @invoice, @depot,
                        COALESCE((SELECT name FROM transporter WHERE id = @transporterId), @transporter),
                        @transporterId, @truck, @driver, @seals, 'ARRIVED', now())
                RETURNING id
                """,
                new
                {
                    tenant = _user.TenantId, site = _user.SiteId, supplier = req.SupplierId,
                    note = req.DeliveryNoteNo, invoice = req.InvoiceNo, depot = req.Depot,
                    transporter = req.Transporter, transporterId = req.TransporterId, truck = req.TruckReg,
                    driver = req.DriverName, seals = req.SealNumbers
                },
                transaction: _uow.Transaction, cancellationToken: ct));

            foreach (var line in req.Lines)
                await conn.ExecuteAsync(new CommandDefinition(
                    """
                    INSERT INTO delivery_line
                      (tenant_id, delivery_id, tank_id, product_id, loaded_litres, unit_cost)
                    SELECT @tenant, @delivery, @tank, t.product_id, @loaded, @cost
                      FROM tank t WHERE t.id = @tank
                    """,
                    new
                    {
                        tenant = _user.TenantId, delivery = id, tank = line.TankId,
                        loaded = line.LoadedLitres, cost = line.UnitCost
                    },
                    transaction: _uow.Transaction, cancellationToken: ct));

            return id;
        }
        catch (PostgresException ex) { throw PostgresErrors.Translate(ex); }
    }

    /// <summary>
    /// Receive the load.
    ///
    /// The received quantity comes from the DIPS either side of the decant, not
    /// from the delivery note. The note is what the depot claims it loaded; the
    /// dip is what reached the ground. When they disagree by more than the
    /// tenant's transit tolerance, that gap is either evaporation, a short load,
    /// or theft in transit — and it is flagged rather than absorbed.
    ///
    /// fn_receive_delivery writes the DELIVERY_IN movements. Until it runs, the
    /// fuel exists on paper only and book stock does not know about it.
    /// </summary>
    public async Task<object> ReceiveAsync(Guid deliveryId, Guid shiftId,
                                           ReceiveDelivery req, CancellationToken ct)
    {
        Require("delivery.receive");
        var conn = await _uow.ConnectionAsync(ct);
        await TankLock.TakeAsync(conn, _uow, ct, req.Lines.Select(l => l.TankId).ToArray());
        try
        {
            // (1170) A truck is received once. This updated the lines and set the
            // delivery back to DECANTING before fn_receive_delivery looked for
            // RECEIVED, so a second receive booked the stock and the bill again.
            var status = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
                "SELECT status FROM delivery WHERE id = @id FOR UPDATE", new { id = deliveryId },
                transaction: _uow.Transaction, cancellationToken: ct));
            if (status is null)
                throw new DomainException("NOT_FOUND", "There is no such delivery.", 404);
            if (status == "RECEIVED")
                throw new DomainException("ALREADY_RECEIVED",
                    "This delivery is already received: its stock and the supplier's bill are in the books.", 409);

            foreach (var line in req.Lines)
            {
                // Two dips, recorded as evidence in their own right.
                if (line.LitresBefore is null && line.DipBeforeMm is null)
                    throw new DomainException("DIP_BEFORE_MISSING",
                        "Dip the tank before the decant, in litres. Without it there is "
                        + "nothing to measure the delivery against.", 422);
                if (line.SoldDuringLitres < 0)
                    throw new DomainException("SOLD_DURING_NEGATIVE",
                        "Litres sold during the offload cannot be negative. Enter 0 if the pumps on this tank were stopped.", 422);
                if (line.LitresAfter is null && line.DipAfterMm is null)
                    throw new DomainException("DIP_AFTER_MISSING",
                        "Dip the tank after the decant, in litres. The difference is what "
                        + "was received, and what a shortfall claim rests on.", 422);

                // Two dips, recorded as evidence in their own right.
                var before = await RecordDipAsync(conn, line.TankId, deliveryId,
                    line.LitresBefore, line.DipBeforeMm, "PRE_DELIVERY", ct);
                var after = await RecordDipAsync(conn, line.TankId, deliveryId,
                    line.LitresAfter, line.DipAfterMm, "POST_DELIVERY", ct);

                await conn.ExecuteAsync(new CommandDefinition(
                    """
                    UPDATE delivery_line
                       SET dip_before_id = @before, dip_after_id = @after,
                           received_litres = (SELECT product_litres FROM dip_reading WHERE id = @after)
                                           - (SELECT product_litres FROM dip_reading WHERE id = @before)
                                           + @sold,
                           sold_during_decant = @sold,
                           rejected_litres = @rejected,
                           rejection_reason = @reason
                     WHERE delivery_id = @delivery AND tank_id = @tank
                    """,
                    new
                    {
                        before, after, delivery = deliveryId, tank = line.TankId, sold = line.SoldDuringLitres,
                        rejected = line.RejectedLitres, reason = line.RejectionReason
                    },
                    transaction: _uow.Transaction, cancellationToken: ct));
            }

            await conn.ExecuteAsync(new CommandDefinition(
                """
                UPDATE delivery
                   SET seals_intact = @seals, seal_photo_url = @photo,
                       decant_ended_at = now(), status = 'DECANTING'
                 WHERE id = @id
                """,
                new { id = deliveryId, seals = req.SealsIntact, photo = req.SealPhotoUrl },
                transaction: _uow.Transaction, cancellationToken: ct));

            var raw = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
                "SELECT fn_receive_delivery(@delivery, @shift, @actor)::text",
                new { delivery = deliveryId, shift = shiftId, actor = _user.StaffId },
                transaction: _uow.Transaction, cancellationToken: ct));

            return System.Text.Json.JsonDocument.Parse(raw ?? "{}").RootElement.Clone();
        }
        catch (PostgresException ex) { throw PostgresErrors.Translate(ex); }
    }

    /// <summary>
    /// (1160) A manager approves a received truck: its gain or loss against the
    /// note is signed for. Not the person who received it; a truck beyond the
    /// transit tolerance needs a written note. Moves no litres and no money.
    /// </summary>
    public async Task<object> ApproveAsync(Guid deliveryId, ApproveDelivery req, CancellationToken ct)
    {
        Require("delivery.approve");
        var conn = await _uow.ConnectionAsync(ct);
        var site = await conn.ExecuteScalarAsync<Guid?>(new CommandDefinition(
            "SELECT site_id FROM delivery WHERE id = @id", new { id = deliveryId },
            transaction: _uow.Transaction, cancellationToken: ct));
        if (site is null)
            throw new DomainException("NOT_FOUND", "There is no such delivery.", 404);
        await StationScope.RequireSiteAsync(conn, _uow, site.Value, ct);
        try
        {
            var raw = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
                "SELECT fn_approve_delivery(@id, @actor, @note)::text",
                new { id = deliveryId, actor = _user.StaffId, note = req.Note },
                transaction: _uow.Transaction, cancellationToken: ct));
            return System.Text.Json.JsonDocument.Parse(raw ?? "{}").RootElement.Clone();
        }
        catch (PostgresException ex) { throw PostgresErrors.Translate(ex); }
    }

    /// <summary>
    /// A decant dip. Litres as read off the chart on the office wall; the
    /// millimetre stick reading only when that is all there is.
    /// </summary>
    private async Task<long> RecordDipAsync(NpgsqlConnection conn, Guid tankId,
        Guid deliveryId, decimal? litres, decimal? dipMm, string context, CancellationToken ct) =>
        await conn.ExecuteScalarAsync<long>(new CommandDefinition(
            """
            INSERT INTO dip_reading
              (tenant_id, site_id, tank_id, context, dip_mm, water_dip_mm,
               gross_litres, water_litres, product_litres, evidence, recorded_by, captured_at)
            SELECT @tenant, t.site_id, @tank, @context::dip_context, @dip, 0,
                   COALESCE(@litres, fn_dip_to_litres(@tank, @dip)), 0,
                   COALESCE(@litres, fn_dip_to_litres(@tank, @dip)),
                   'PENDING', @actor, now()
              FROM tank t WHERE t.id = @tank
            RETURNING id
            """,
            new
            {
                tenant = _user.TenantId, tank = tankId, context, litres, dip = dipMm,
                actor = _user.StaffId, delivery = deliveryId
            },
            transaction: _uow.Transaction, cancellationToken: ct));

    /// <summary>
    /// The company's suppliers, by name, for whoever receives a truck. The form
    /// offered six Ugandan names typed into the screen and sent none of them:
    /// the supplier went into the transporter field and no delivery recorded
    /// who supplied it. Names only -- balances are a financial report.
    /// </summary>
    public async Task<IReadOnlyList<SupplierChoice>> SuppliersAsync(CancellationToken ct)
    {
        if (!_user.Can("delivery.receive") && !_user.Can("report.view"))
            throw new DomainException("FORBIDDEN", "Suppliers are listed for people who receive deliveries.", 403);
        var conn = await _uow.ConnectionAsync(ct);
        return (await conn.QueryAsync<SupplierChoice>(new CommandDefinition(
            "SELECT id AS Id, name AS Name FROM supplier WHERE is_active ORDER BY name",
            transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }

    /// <summary>The company's transporters, for a delivery to choose (840).</summary>
    public async Task<IReadOnlyList<TransporterChoice>> TransportersAsync(CancellationToken ct)
    {
        if (!_user.Can("delivery.receive") && !_user.Can("report.view"))
            throw new DomainException("FORBIDDEN", "The transporter list is for people who receive or report on deliveries.", 403);
        var conn = await _uow.ConnectionAsync(ct);
        return (await conn.QueryAsync<TransporterChoice>(new CommandDefinition(
            "SELECT id AS Id, name AS Name, phone AS Phone FROM transporter WHERE is_active ORDER BY name",
            transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }

    /// <summary>
    /// Add a transporter. A name already on the list, however it is
    /// capitalised or spaced, is that transporter: it is returned, not doubled.
    /// </summary>
    public async Task<TransporterChoice> AddTransporterAsync(NewTransporter req, CancellationToken ct)
    {
        Require("delivery.receive");
        var name = System.Text.RegularExpressions.Regex.Replace((req.Name ?? "").Trim(), @"\s+", " ");
        if (name.Length < 2)
            throw new DomainException("TRANSPORTER_NAME", "Give the transporter's name, as on its papers.", 422);
        var conn = await _uow.ConnectionAsync(ct);
        var found = await conn.QuerySingleOrDefaultAsync<TransporterChoice>(new CommandDefinition(
            """
            SELECT id AS Id, name AS Name, phone AS Phone FROM transporter
             WHERE lower(regexp_replace(btrim(name), '\s+', ' ', 'g')) = lower(@name)
            """, new { name }, transaction: _uow.Transaction, cancellationToken: ct));
        if (found is not null) return found;
        return await conn.QuerySingleAsync<TransporterChoice>(new CommandDefinition(
            """
            INSERT INTO transporter (tenant_id, name, phone) VALUES (@tenant, @name, @phone)
            RETURNING id AS Id, name AS Name, phone AS Phone
            """, new { tenant = _user.TenantId, name, phone = string.IsNullOrWhiteSpace(req.Phone) ? null : req.Phone.Trim() },
            transaction: _uow.Transaction, cancellationToken: ct));
    }

    /// <summary>
    /// The truck statement: each received delivery line by the company's rule
    /// (810) -- the note's quantity at 20 C against what went into the tank
    /// (dips, plus what was sold during the offload). A gain went into stock
    /// free; a loss is owed by the transporter at cost.
    /// </summary>
    public async Task<IReadOnlyList<TruckStatementRow>> TrucksAsync(DateOnly from, DateOnly to, CancellationToken ct)
    {
        if (!_user.Can("delivery.receive") && !_user.Can("report.view"))
            throw new DomainException("FORBIDDEN", "The truck statement is for people who receive or report on deliveries.", 403);
        var conn = await _uow.ConnectionAsync(ct);
        return (await conn.QueryAsync<TruckStatementRow>(new CommandDefinition(
            """
            SELECT delivery_id AS DeliveryId, site_name AS SiteName, site_kind AS SiteKind,
                   delivered_on::text AS DeliveredOn, truck_reg AS TruckReg, transporter AS Transporter,
                   driver_name AS DriverName, delivery_note_no AS DeliveryNoteNo, supplier_name AS SupplierName,
                   product_code AS ProductCode, tank_code AS TankCode,
                   at20_litres AS At20Litres, dip_before_litres AS DipBeforeLitres, dip_after_litres AS DipAfterLitres,
                   sold_during_litres AS SoldDuringLitres, received_litres AS ReceivedLitres,
                   gain_litres AS GainLitres, loss_litres AS LossLitres, unit_cost AS UnitCost, loss_value AS LossValue,
                   approved_at AS ApprovedAt, approved_by_name AS ApprovedByName, approval_note AS ApprovalNote,
                   expected_after_litres AS ExpectedAfterLitres, transporter_id AS TransporterId
              FROM v_truck_statement
             WHERE fn_station_scope_ok(site_id)
               AND delivered_on BETWEEN @from AND @to
             ORDER BY truck_reg, delivered_on DESC, delivery_note_no
            """, new { from, to }, transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }

    /// <summary>(1240) By transporter: what approved short trucks owe, what is cleared, what is left to deduct.</summary>
    public async Task<IReadOnlyList<TransporterBalanceRow>> TransporterBalancesAsync(CancellationToken ct)
    {
        if (!_user.Can("report.view"))
            throw new DomainException("FORBIDDEN", "Transporters' balances are for people who read reports.", 403);
        var conn = await _uow.ConnectionAsync(ct);
        return (await conn.QueryAsync<TransporterBalanceRow>(new CommandDefinition(
            """
            SELECT transporter_id AS TransporterId, name AS Name, owed_approved AS OwedApproved,
                   awaiting_approval AS AwaitingApproval, short_trucks AS ShortTrucks,
                   deducted AS Deducted, paid AS Paid, waived AS Waived, to_deduct AS ToDeduct
              FROM v_transporter_balance ORDER BY to_deduct DESC, name
            """, transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }

    /// <summary>(1240) Head office clears part or all of what a transporter owes.</summary>
    public async Task<Guid> SettleTransporterAsync(Guid transporterId, SettleTransporter req, CancellationToken ct)
    {
        Require("delivery.approve");
        var conn = await _uow.ConnectionAsync(ct);
        try
        {
            return await conn.ExecuteScalarAsync<Guid>(new CommandDefinition(
                "SELECT fn_settle_transporter(@t, @m, @a, @r, @n, @actor)",
                new { t = transporterId, m = (req.Method ?? "").Trim().ToUpperInvariant(), a = req.Amount,
                      r = req.Reference ?? "", n = req.Note, actor = _user.StaffId },
                transaction: _uow.Transaction, cancellationToken: ct));
        }
        catch (PostgresException ex) { throw PostgresErrors.Translate(ex); }
    }

    public async Task<IReadOnlyList<DeliveryView>> ListAsync(int days, CancellationToken ct)
    {
        var conn = await _uow.ConnectionAsync(ct);
        return (await conn.QueryAsync<DeliveryView>(new CommandDefinition(
            """
            SELECT d.id, d.delivery_note_no AS DeliveryNoteNo, s.name AS SupplierName,
                   d.truck_reg AS TruckReg, d.status AS Status,
                   d.seals_intact AS SealsIntact, d.arrived_at AS ArrivedAt,
                   d.settle_until AS SettleUntil,
                   COALESCE(SUM(dl.loaded_litres), 0)  AS LoadedLitres,
                   SUM(dl.received_litres)             AS ReceivedLitres,
                   SUM(dl.transit_variance)            AS TransitVariance,
                   d.approved_at AS ApprovedAt, ap.full_name AS ApprovedByName,
                   d.approval_note AS ApprovalNote, d.received_by AS ReceivedBy
              FROM delivery d
              LEFT JOIN supplier s ON s.id = d.supplier_id
              LEFT JOIN staff ap ON ap.id = d.approved_by
              LEFT JOIN delivery_line dl ON dl.delivery_id = d.id
             WHERE d.arrived_at > now() - (@days || ' days')::interval
               -- A station sees its own deliveries; head office, the company's.
               AND fn_station_scope_ok(d.site_id)
             GROUP BY d.id, s.name, ap.full_name
             ORDER BY d.arrived_at DESC
            """,
            new { days }, transaction: _uow.Transaction, cancellationToken: ct))).ToList();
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

/// <summary>A transporter on the company's list.</summary>
public sealed class TransporterChoice
{
    public Guid Id { get; set; }
    public string Name { get; set; } = "";
    public string? Phone { get; set; }
}

/// <summary>One delivery line on a truck's statement.</summary>
public sealed class TruckStatementRow
{
    public Guid DeliveryId { get; set; }
    public string SiteName { get; set; } = "";
    public string SiteKind { get; set; } = "";
    public string DeliveredOn { get; set; } = "";
    public string TruckReg { get; set; } = "";
    public string Transporter { get; set; } = "";
    public string? DriverName { get; set; }
    public string DeliveryNoteNo { get; set; } = "";
    public string? SupplierName { get; set; }
    public string ProductCode { get; set; } = "";
    public string TankCode { get; set; } = "";
    /// <summary>The delivery note's quantity at 20 C.</summary>
    public decimal At20Litres { get; set; }
    public decimal? DipBeforeLitres { get; set; }
    public decimal? DipAfterLitres { get; set; }
    public decimal SoldDuringLitres { get; set; }
    /// <summary>Into the tank: dip after - dip before + sold during the offload.</summary>
    public decimal ReceivedLitres { get; set; }
    public decimal GainLitres { get; set; }
    public decimal LossLitres { get; set; }
    public decimal? UnitCost { get; set; }
    /// <summary>The loss at cost: what the transporter owes.</summary>
    public decimal LossValue { get; set; }
    /// <summary>(1160) The manager's approval of the truck; null while it waits.</summary>
    public DateTime? ApprovedAt { get; set; }
    public string? ApprovedByName { get; set; }
    public string? ApprovalNote { get; set; }
    /// <summary>(1240) What the tank should read after: dip before + note at 20 C - sold during.</summary>
    public decimal? ExpectedAfterLitres { get; set; }
    public Guid? TransporterId { get; set; }
}

/// <summary>(1240) What a transporter owes for short trucks, and what is cleared.</summary>
public sealed class TransporterBalanceRow
{
    public Guid TransporterId { get; set; }
    public string Name { get; set; } = "";
    public decimal OwedApproved { get; set; }
    public decimal AwaitingApproval { get; set; }
    public long ShortTrucks { get; set; }
    public decimal Deducted { get; set; }
    public decimal Paid { get; set; }
    public decimal Waived { get; set; }
    public decimal ToDeduct { get; set; }
}

/// <summary>(1240) Clearing a transporter's shortages: DEDUCTED from a payment, PAID, or WAIVED.</summary>
public record SettleTransporter(string Method, decimal Amount, string Reference, string? Note);

/// <summary>A supplier to choose on a delivery.</summary>
public sealed class SupplierChoice
{
    public Guid Id { get; set; }
    public string Name { get; set; } = "";
}

public static class DeliveryEndpoints
{
    public static void MapDeliveries(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api/deliveries").RequireAuthorization();

        g.MapGet("/", async (int? days, DeliveryService s, CancellationToken ct) =>
            Results.Ok(await s.ListAsync(days ?? 30, ct)));

        g.MapGet("/trucks", async (DateOnly? from, DateOnly? to, DeliveryService s, CancellationToken ct) =>
        {
            var today = DateOnly.FromDateTime(DateTime.UtcNow);
            return Results.Ok(await s.TrucksAsync(from ?? today.AddDays(-30), to ?? today, ct));
        });

        g.MapGet("/transporters", async (DeliveryService s, CancellationToken ct) =>
            Results.Ok(await s.TransportersAsync(ct)));
        g.MapGet("/transporters/balances", async (DeliveryService s, CancellationToken ct) =>
            Results.Ok(await s.TransporterBalancesAsync(ct)));
        g.MapPost("/transporters/{id:guid}/settle", async (Guid id, SettleTransporter req, DeliveryService s, CancellationToken ct) =>
            Results.Ok(new { settlementId = await s.SettleTransporterAsync(id, req, ct) }));
        g.MapPost("/transporters", async (NewTransporter req, DeliveryService s, CancellationToken ct) =>
            Results.Ok(await s.AddTransporterAsync(req, ct)));

        g.MapGet("/suppliers", async (DeliveryService s, CancellationToken ct) =>
            Results.Ok(await s.SuppliersAsync(ct)));


        g.MapPost("/", async (CreateDelivery req, DeliveryService s, CancellationToken ct) =>
            Results.Ok(new { deliveryId = await s.CreateAsync(req, ct) }));

        g.MapPost("/{id:guid}/receive",
            async (Guid id, Guid shiftId, ReceiveDelivery req, DeliveryService s,
                   CancellationToken ct) =>
                Results.Ok(await s.ReceiveAsync(id, shiftId, req, ct)));

        g.MapPost("/{id:guid}/approve",
            async (Guid id, ApproveDelivery req, DeliveryService s, CancellationToken ct) =>
                Results.Ok(await s.ApproveAsync(id, req, ct)));
    }
}
