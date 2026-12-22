using System.Text.Json;
using Dapper;
using Fcms.Api.Common;
using Fcms.Api.Infrastructure;
using Npgsql;

namespace Fcms.Api.Features.Shifts;

// ---------------------------------------------------------------------------
// Contracts
// ---------------------------------------------------------------------------
/// <summary>
/// An opening dip, in LITRES.
///
/// The same shape as ClosingDip and for the same reason: the operator reads
/// the stick, looks the volume up on the chart taped to the office wall, and
/// the figure they carry to the office IS the litres. Asking for millimetres
/// so the server can redo that lookup adds a step and makes every number
/// depend on a calibration chart that shipped as a straight line -- and a real
/// tank is a cylinder, so a straight line is wrong at both ends.
///
/// DipMm stays, optional, for a station that records the stick reading too.
/// fn_dip_litres accepts either and prefers litres.
///
/// This record was missed when ClosingDip was converted. The serialisation
/// below was updated and the record was not, which is a compile error -- and
/// there is no C# compiler in the environment this was written in, so it
/// reached the user's build instead.
/// </summary>
public record OpeningDip(Guid TankId, decimal ProductLitres, decimal? WaterLitres,
    decimal? DipMm, decimal? WaterDipMm,
    decimal? TemperatureC, string? PhotoUrl, DateTime? CapturedAt);

/// <summary>OpeningReason: needed only when a typed opening is not where the nozzle
/// last closed (1070): a meter replaced or repaired. It goes to the manager flagged.</summary>
public record RosterLine(Guid NozzleId, Guid AttendantId,
    decimal? VolumeTotalizer, decimal? ElectronicTotalizer, string? PhotoUrl,
    string? OpeningReason = null);

public record OpenShiftRequest(string Label, List<OpeningDip> OpeningDips,
    List<RosterLine> Roster, DateOnly? BusinessDate);

/// <summary>Both meters are read at every close (730). DifferenceReason is
/// needed only when the electronic head's litres and the manual meter's are
/// more than 1 L apart: the close then goes to the manager flagged.</summary>
public record ClosingReading(Guid AssignmentId, decimal VolumeTotalizer,
    decimal? ElectronicTotalizer, decimal? AmountTotalizer, bool IsRollover,
    string? PhotoUrl, string? EvidenceReason, DateTime? CapturedAt,
    string? DifferenceReason = null);

/// <summary>
/// A dip, in LITRES.
///
/// The operator already has this figure -- they read the stick and look it up
/// on the chart taped to the office wall. Asking for millimetres so the server
/// could redo that lookup added a step, added a place to mistype, and made
/// every number depend on a calibration chart that shipped as a straight line.
/// A real tank is a cylinder, so a straight line is wrong at both ends, which
/// is exactly where a tank sits after a delivery or before one.
///
/// DipMm is kept and optional, for a station that records the stick reading
/// too. The database accepts either and prefers litres.
/// </summary>
public record ClosingDip(Guid TankId, decimal ProductLitres, decimal? WaterLitres,
    decimal? DipMm, decimal? WaterDipMm,
    decimal? TemperatureC, string? PhotoUrl, DateTime? CapturedAt,
    // (1220) At a close: why the tank is past tolerance. Required then, as a
    // shortage's reason is; ignored at an opening.
    string? VarianceReason = null);

public record TenderLine(string ChannelCode, decimal Amount, string? Reference,
    string? EvidenceUrl);

public record CashUpDeclaration(Guid AttendantId, decimal Cash,
    List<TenderLine>? Tenders, string? ShortageReason, string? Notes);

/// <summary>
/// CloseReason is not cosmetic. A two-hour segment closed for PRICE_CHANGE is
/// normal; the same segment recorded as SCHEDULED looks like a missed handover
/// on every report that follows it.
/// </summary>
public record CloseShiftRequest(string Reason, List<ClosingReading> Readings,
    List<ClosingDip> Dips, List<CashUpDeclaration> CashUps);

public record CloseResult(Guid ShiftId, int MeterEvents, int TanksReconciled,
    int CashUps, int Exceptions);

/// <summary>
/// What the close WOULD do, per attendant and per tank.
///
/// The preview runs the real fn_close_shift inside a savepoint, so while it is
/// running the cash-up rows genuinely exist and can be read. Capturing them
/// before the rollback is what lets a supervisor see each person's position
/// rather than a count of how many were processed.
///
/// It has to be read INSIDE the savepoint. After the rollback these rows are
/// gone, which is the point.
/// </summary>
public record PreviewResult(Guid ShiftId, int MeterEvents, int TanksReconciled,
    int Exceptions,
    List<CashUpView> CashUps,
    List<TankView> Tanks);

/// <summary>A closed shift with its money and tank variance, for the shift report.</summary>
public sealed class ShiftReportRow
{
    public Guid Id { get; set; }
    public DateOnly BusinessDate { get; set; }
    public string Label { get; set; } = "";
    public string State { get; set; } = "";
    public string OpenedByName { get; set; } = "";
    /// <summary>(1230) SCHEDULED, AUDIT, PRICE_CHANGE...; and who closed it.</summary>
    public string? ClosedReason { get; set; }
    public string? ClosedByName { get; set; }
    public string SiteName { get; set; } = "";
    /// <summary>Fuel sold, as charged to the attendants: each line rounded.</summary>
    public decimal SalesValue { get; set; }
    public decimal SalesLitres { get; set; }
    /// <summary>Shop and lubricant sales, charged to their sellers.</summary>
    public decimal ShopValue { get; set; }
    public int OpenExceptions { get; set; }
    public decimal CashDeclared { get; set; }
    public decimal ElectronicDeclared { get; set; }
    public decimal CreditTotal { get; set; }
    /// <summary>Credit at an agreed price: the pump value less what the customer owes.</summary>
    public decimal PriceAgreementTotal { get; set; }
    public decimal DiscountTotal { get; set; }
    public decimal ShortageRaised { get; set; }
    /// <summary>Handed in over what was owed. The shift balances as
    /// fuel + shop = cash + electronic + credit + agreed-price + discounts + shortage - overage.</summary>
    public decimal OverageRaised { get; set; }
    /// <summary>Closing dip minus book as at the close. Negative is fuel missing.</summary>
    public decimal VarianceLitres { get; set; }
    /// <summary>The variance at each tank's average cost.</summary>
    public decimal VarianceValue { get; set; }
    /// <summary>Read from the query as JSON; sent as <see cref="Grades"/>.</summary>
    [System.Text.Json.Serialization.JsonIgnore]
    public string GradesJson { get; set; } = "[]";
    /// <summary>Each fuel on its own; they sum to the shift's litres, value and variance.</summary>
    public IReadOnlyList<GradeFigure> Grades =>
        JsonSerializer.Deserialize<List<GradeFigure>>(GradesJson, GradeJson) ?? new();
    private static readonly JsonSerializerOptions GradeJson = new() { PropertyNameCaseInsensitive = true };
}

/// <summary>One fuel's part of a shift.</summary>
public sealed class GradeFigure
{
    public string Code { get; set; } = "";
    public decimal Litres { get; set; }
    public decimal Value { get; set; }
    public decimal VarianceLitres { get; set; }
}

/// <summary>Dapper target: a class with settable properties, so Dapper
/// assigns column by column instead of matching a whole constructor.
/// See docs/DAPPER.md for why that matters.</summary>
public sealed class ShiftSummary
{
    public Guid Id { get; set; }
    public DateOnly BusinessDate { get; set; }
    public string Label { get; set; } = "";
    public int Segment { get; set; }
    public string State { get; set; } = "";
    public string? ClosedReason { get; set; }
    /// <summary>(1230) Who closed it: on an AUDIT close, head office's visitor.</summary>
    public string? ClosedByName { get; set; }
    public DateTime OpenedAt { get; set; }
    public DateTime? ClosedAt { get; set; }
    public string OpenedByName { get; set; } = "";
    public decimal SalesValue { get; set; }
    public decimal SalesLitres { get; set; }
    public int OpenExceptions { get; set; }
}

/// <summary>Dapper target: a class with settable properties, so Dapper
/// assigns column by column instead of matching a whole constructor.
/// See docs/DAPPER.md for why that matters.</summary>
public sealed class AssignmentView
{
    public Guid Id { get; set; }
    public Guid NozzleId { get; set; }
    public string NozzleCode { get; set; } = "";
    public string PumpCode { get; set; } = "";
    public string ProductCode { get; set; } = "";
    public Guid AttendantId { get; set; }
    public string AttendantName { get; set; } = "";
    public string EmployeeNo { get; set; } = "";
    public string State { get; set; } = "";
    public decimal? OpeningTotalizer { get; set; }
    public decimal? ClosingTotalizer { get; set; }
    /// <summary>The electronic head, read alongside (730). Its total differs
    /// from the manual one; only the litres compare.</summary>
    public decimal? OpeningElectronic { get; set; }
    public decimal? ClosingElectronic { get; set; }
    public decimal? GrossLitres { get; set; }
    public decimal? DivergenceLitres { get; set; }
}

/// <summary>Dapper target: a class with settable properties, so Dapper
/// assigns column by column instead of matching a whole constructor.
/// See docs/DAPPER.md for why that matters.</summary>
public sealed class TankView
{
    public Guid TankId { get; set; }
    public string Code { get; set; } = "";
    public string ProductCode { get; set; } = "";
    public decimal BookLitres { get; set; }
    /// <summary>The dip taken when this shift opened; null if none was taken.</summary>
    public decimal? OpeningLitres { get; set; }
    /// <summary>Litres posted into this tank by deliveries decanted in this shift.</summary>
    public decimal ReceivedLitres { get; set; }
    public decimal? ActualLitres { get; set; }
    public decimal? VarianceLitres { get; set; }
    public decimal? VariancePct { get; set; }
    public bool? WithinTolerance { get; set; }
    public decimal NominalLitres { get; set; }
    public decimal SafeFill { get; set; }
    public decimal DeadStock { get; set; }
}

/// <summary>Dapper target: a class with settable properties, so Dapper
/// assigns column by column instead of matching a whole constructor.
/// See docs/DAPPER.md for why that matters.</summary>
public sealed class CashUpView
{
    public Guid CashUpId { get; set; }
    public Guid StaffId { get; set; }
    public string FullName { get; set; } = "";
    public string Status { get; set; } = "";
    public decimal SalesValue { get; set; }
    public decimal CashDeclared { get; set; }
    public decimal ElectronicDeclared { get; set; }
    public decimal CreditTotal { get; set; }
    public decimal DiscountTotal { get; set; }
    public decimal ShortageRaised { get; set; }
    public decimal OverageRaised { get; set; }
    /// <summary>Short (+) or over (-): what the counted cash missed the
    /// expected cash by. It was the sum of the cash-up's lines, which the close
    /// makes nil with the shortage line itself -- so every attendant showed as
    /// balanced and the screen never asked why anyone was short (730).</summary>
    public decimal Unallocated { get; set; }
    /// <summary>Handed in exactly what was owed: no shortage, no overage.</summary>
    public bool IsBalanced { get; set; }

    // --- the statement (730): from the meters to the cash in hand ---------
    public decimal MeteredLitres { get; set; }
    public decimal TestLitres { get; set; }
    public decimal OwnUseLitres { get; set; }
    public decimal ReturnedLitres { get; set; }
    /// <summary>Metered less tests, own use and returns to tank.</summary>
    public decimal SoldLitres { get; set; }
    public decimal FuelValue { get; set; }
    public decimal ShopValue { get; set; }
    public decimal MobileMoney { get; set; }
    /// <summary>Card and vouchers.</summary>
    public decimal CardAndVouchers { get; set; }
    /// <summary>Credit at agreed prices: pump value less what the customer owes.</summary>
    public decimal AgreedPrices { get; set; }
    public decimal CashDropped { get; set; }
    public decimal CashAtClose { get; set; }
    /// <summary>Less than the currency's smallest unit, settled as rounding
    /// (790): the cents in litres x price that no one can hand in.</summary>
    public decimal Rounding { get; set; }
    /// <summary>Fuel + shop - mobile money - card - credit - agreed prices
    /// - discounts - drops - rounding: what the attendant should still be
    /// holding, in what can be handed in.</summary>
    public decimal ExpectedCash { get; set; }
}

public record ShiftDetail(ShiftSummary Shift, List<AssignmentView> Assignments,
    List<TankView> Tanks, List<CashUpView> CashUps)
{
    /// <summary>How far the two meters on a nozzle may differ, in litres: the
    /// company's rule, so the close screen warns as the close itself will.</summary>
    public decimal MeterToleranceLitres { get; init; } = 1;
}

// ---------------------------------------------------------------------------

/// <summary>Dapper target: class with settable properties. See docs/DAPPER.md.</summary>
public sealed class AttendantTenderRow
{
    public Guid CashUpId { get; set; }
    public string AttendantName { get; set; } = "";
    public string EmployeeNo { get; set; } = "";
    public string Settlement { get; set; } = "";
    public string? ChannelCode { get; set; }
    public string? ChannelName { get; set; }
    public string? TillNumber { get; set; }
    public decimal Amount { get; set; }
    public string? Reference { get; set; }
}

public sealed class ShiftService
{
    private readonly IUnitOfWork _uow;
    private readonly ICurrentUser _user;

    public ShiftService(IUnitOfWork uow, ICurrentUser user) => (_uow, _user) = (uow, user);

    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower
    };

    /// <summary>
    /// Open a shift.
    ///
    /// Everything happens inside fn_open_shift: the shift row, the captured
    /// prices, the opening dips and the roster with each nozzle's carried-forward
    /// opening reading. Splitting that across API calls is how v1 ended up with
    /// shifts that had a roster and no prices.
    /// </summary>
    public async Task<Guid> OpenAsync(OpenShiftRequest req, Guid? predecessorId,
                                      CancellationToken ct)
    {
        Require("shift.open");

        if (req.OpeningDips.Count == 0)
            throw new DomainException("NO_OPENING_DIPS",
                "A shift cannot open without dipping every tank. Without an opening "
                + "position, the closing variance means nothing.");

        var conn = await _uow.ConnectionAsync(ct);
        try
        {
            return await conn.ExecuteScalarAsync<Guid>(new CommandDefinition(
                """
                SELECT fn_open_shift(@site, @label, @actor,
                                     @dips::jsonb, @roster::jsonb,
                                     @predecessor, @businessDate)
                """,
                new
                {
                    site = _user.SiteId,
                    label = req.Label,
                    actor = _user.StaffId,
                    dips = JsonSerializer.Serialize(req.OpeningDips.Select(d => new
                    {
                        tank_id = d.TankId,
                        product_litres = d.ProductLitres,
                        water_litres = d.WaterLitres,
                        dip_mm = d.DipMm,
                        water_dip_mm = d.WaterDipMm,
                        temperature_c = d.TemperatureC,
                        photo_url = d.PhotoUrl,
                        captured_at = d.CapturedAt
                    }), Json),
                    roster = JsonSerializer.Serialize(req.Roster.Select(r => new
                    {
                        nozzle_id = r.NozzleId,
                        attendant_id = r.AttendantId,
                        volume_totalizer = r.VolumeTotalizer,
                        electronic_totalizer = r.ElectronicTotalizer,
                        photo_url = r.PhotoUrl,
                        opening_reason = r.OpeningReason
                    }), Json),
                    predecessor = predecessorId,
                    businessDate = req.BusinessDate
                },
                transaction: _uow.Transaction, cancellationToken: ct));
        }
        catch (PostgresException ex) { throw PostgresErrors.Translate(ex); }
    }

    /// <summary>
    /// Close a shift.
    ///
    /// One call, one transaction, both ledgers. The deferred constraint triggers
    /// fire at COMMIT — so this can appear to succeed all the way through and
    /// still be refused if the litres or the shillings do not add up. That is
    /// the intended behaviour, and it is why the whole close is a single
    /// database function rather than an orchestration in C#.
    /// </summary>
    public async Task<CloseResult> CloseAsync(Guid shiftId, CloseShiftRequest req,
                                              CancellationToken ct)
    {
        Require("shift.close");

        if (!AllowedReasons.Contains(req.Reason))
            throw new DomainException("BAD_CLOSE_REASON",
                $"'{req.Reason}' is not a close reason. Use one of: "
                + string.Join(", ", AllowedReasons));

        var conn = await _uow.ConnectionAsync(ct);
        // (1230) A surprise close on a visit is head office's alone, and is
        // kept as such on the shift: AUDIT, with who closed it.
        if (string.Equals(req.Reason, "AUDIT", StringComparison.OrdinalIgnoreCase)
            && !await conn.ExecuteScalarAsync<bool>(new CommandDefinition(
                "SELECT fn_is_head_office(@me)", new { me = _user.StaffId },
                transaction: _uow.Transaction, cancellationToken: ct)))
            throw new DomainException("AUDIT_CLOSE_HEAD_OFFICE_ONLY",
                "An audit close is made by head office.", 403);
        try
        {
            var raw = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
                """
                SELECT fn_close_shift(@shift, @actor, @reason::close_reason,
                                      @readings::jsonb, @dips::jsonb, @cashups::jsonb)::text
                """,
                new
                {
                    shift = shiftId,
                    actor = _user.StaffId,
                    reason = req.Reason,
                    readings = JsonSerializer.Serialize(req.Readings.Select(r => new
                    {
                        assignment_id = r.AssignmentId,
                        volume_totalizer = r.VolumeTotalizer,
                        electronic_totalizer = r.ElectronicTotalizer,
                        amount_totalizer = r.AmountTotalizer,
                        is_rollover = r.IsRollover,
                        photo_url = r.PhotoUrl,
                        evidence_reason = r.EvidenceReason,
                        captured_at = r.CapturedAt,
                        difference_reason = r.DifferenceReason
                    }), Json),
                    dips = JsonSerializer.Serialize(req.Dips.Select(d => new
                    {
                        tank_id = d.TankId,
                        product_litres = d.ProductLitres,
                        water_litres = d.WaterLitres,
                        dip_mm = d.DipMm,
                        water_dip_mm = d.WaterDipMm,
                        temperature_c = d.TemperatureC,
                        photo_url = d.PhotoUrl,
                        captured_at = d.CapturedAt,
                        variance_reason = d.VarianceReason
                    }), Json),
                    cashups = JsonSerializer.Serialize(req.CashUps.Select(c => new
                    {
                        attendant_id = c.AttendantId,
                        cash = c.Cash,
                        tenders = (c.Tenders ?? new()).Select(t => new
                        {
                            channel_code = t.ChannelCode,
                            amount = t.Amount,
                            reference = t.Reference,
                            evidence_url = t.EvidenceUrl
                        }),
                        shortage_reason = c.ShortageReason,
                        notes = c.Notes
                    }), Json)
                },
                transaction: _uow.Transaction, cancellationToken: ct));

            using var doc = JsonDocument.Parse(raw ?? "{}");
            var r = doc.RootElement;
            return new CloseResult(shiftId,
                r.GetProperty("meter_events").GetInt32(),
                r.GetProperty("tanks_reconciled").GetInt32(),
                r.GetProperty("cash_ups").GetInt32(),
                r.GetProperty("exceptions").GetInt32());
        }
        catch (PostgresException ex) { throw PostgresErrors.Translate(ex); }
    }

    /// <summary>
    /// A dry run of the close.
    ///
    /// It executes the real thing inside a SAVEPOINT and rolls back, so the
    /// numbers a supervisor sees on the review screen are produced by exactly
    /// the code that will produce the committed ones. v1 recalculated the
    /// preview in TypeScript, which disagreed with the database by a few litres
    /// on every close — and a manager shown one number and printed another
    /// stops trusting both.
    /// </summary>
    public async Task<PreviewResult> PreviewAsync(Guid shiftId, CloseShiftRequest req,
                                                CancellationToken ct)
    {
        Require("shift.close");
        var conn = await _uow.ConnectionAsync(ct);

        // Preview mode (730): the close shows a shortage instead of refusing it
        // for want of a reason -- this is how the supervisor finds out who is
        // short. Set inside the savepoint, so the rollback clears it too.
        await conn.ExecuteAsync(new CommandDefinition(
            "SAVEPOINT close_preview; SELECT set_config('fcms.close_preview', 'on', true)",
            transaction: _uow.Transaction, cancellationToken: ct));
        try
        {
            var result = await CloseAsync(shiftId, req, ct);

            // Force the deferred triggers to run now. Without this, an
            // unbalanced cash-up would pass the preview and fail the real
            // close — the preview would be a lie in exactly the case where a
            // supervisor most needs the truth.
            await conn.ExecuteAsync(new CommandDefinition("SET CONSTRAINTS ALL IMMEDIATE",
                transaction: _uow.Transaction, cancellationToken: ct));

            // Read the positions while they still exist. After the rollback in
            // the finally below they are gone, so this is the only moment a
            // per-attendant figure can be taken -- and it is the real one,
            // computed by the same function that will run for the commit.
            var detail = await GetAsync(shiftId, ct);

            return new PreviewResult(
                result.ShiftId, result.MeterEvents, result.TanksReconciled,
                result.Exceptions,
                detail?.CashUps.ToList() ?? [],
                detail?.Tanks.ToList() ?? []);
        }
        finally
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "ROLLBACK TO SAVEPOINT close_preview; SET CONSTRAINTS ALL DEFERRED",
                transaction: _uow.Transaction, cancellationToken: ct));
        }
    }

    public async Task ApproveAsync(Guid shiftId, CancellationToken ct)
    {
        Require("shift.approve");
        var conn = await _uow.ConnectionAsync(ct);
        try
        {
            var n = await conn.ExecuteAsync(new CommandDefinition(
                """
                UPDATE shift SET state = 'APPROVED', approved_by = @actor, approved_at = now()
                 WHERE id = @id AND state = 'DECLARED'
                """,
                new { id = shiftId, actor = _user.StaffId },
                transaction: _uow.Transaction, cancellationToken: ct));

            if (n == 0)
                throw new DomainException("SHIFT_NOT_DECLARED",
                    "Only a declared shift can be approved. Check whether it has been "
                    + "closed, or already signed off.", 409);
        }
        catch (PostgresException ex) { throw PostgresErrors.Translate(ex); }
    }

    /// <summary>
    /// The full picture of one shift. Every number here is DERIVED — book stock
    /// from fn_book_stock, the cash position from v_cash_up_position. There is
    /// no stored total to have gone stale since the close.
    /// </summary>
    public async Task<ShiftDetail?> GetAsync(Guid shiftId, CancellationToken ct)
    {
        var conn = await _uow.ConnectionAsync(ct);
        await StationScope.RequireShiftAsync(conn, _uow, shiftId, ct);

        var shift = await conn.QuerySingleOrDefaultAsync<ShiftSummary>(new CommandDefinition(
            """
            SELECT s.id, s.business_date AS BusinessDate, s.label, s.segment,
                   s.state::text AS State, s.closed_reason::text AS ClosedReason,
                   (SELECT full_name FROM staff WHERE id = s.closed_by) AS ClosedByName,
                   s.opened_at AS OpenedAt, s.closed_at AS ClosedAt,
                   op.full_name AS OpenedByName,
                   COALESCE(sales.value, 0)  AS SalesValue,
                   COALESCE(sales.litres, 0) AS SalesLitres,
                   COALESCE(ex.n, 0)         AS OpenExceptions
              FROM shift s
              JOIN staff op ON op.id = s.opened_by
              LEFT JOIN (
                SELECT me.shift_id,
                       SUM(round(md.litres * md.unit_price, 2)) AS value,
                       SUM(md.litres)                 AS litres
                  FROM meter_event me
                  JOIN metered_disposition md
                    ON md.meter_event_id = me.id AND md.kind = 'SALE'
                 GROUP BY me.shift_id) sales ON sales.shift_id = s.id
              LEFT JOIN (
                SELECT shift_id, count(*) AS n FROM exception_flag
                 WHERE resolved_at IS NULL GROUP BY shift_id) ex ON ex.shift_id = s.id
             WHERE s.id = @id
            """,
            new { id = shiftId }, transaction: _uow.Transaction, cancellationToken: ct));

        if (shift is null) return null;

        var assignments = (await conn.QueryAsync<AssignmentView>(new CommandDefinition(
            """
            SELECT na.id, na.nozzle_id AS NozzleId, n.code AS NozzleCode,
                   p.code AS PumpCode, pr.code AS ProductCode,
                   na.attendant_id AS AttendantId, st.full_name AS AttendantName,
                   st.employee_no AS EmployeeNo,
                   na.state AS State,
                   mo.volume_totalizer AS OpeningTotalizer,
                   mc.volume_totalizer AS ClosingTotalizer,
                   mo.electronic_totalizer AS OpeningElectronic,
                   mc.electronic_totalizer AS ClosingElectronic,
                   me.gross_litres     AS GrossLitres,
                   me.divergence_litres AS DivergenceLitres
              FROM nozzle_assignment na
              JOIN nozzle n  ON n.id = na.nozzle_id
              JOIN pump p    ON p.id = n.pump_id
              JOIN tank t    ON t.id = n.tank_id
              JOIN product pr ON pr.id = t.product_id
              JOIN staff st  ON st.id = na.attendant_id
              LEFT JOIN meter_reading mo ON mo.assignment_id = na.id AND mo.is_opening
              LEFT JOIN meter_reading mc ON mc.assignment_id = na.id AND NOT mc.is_opening
              LEFT JOIN meter_event me   ON me.assignment_id = na.id
             WHERE na.shift_id = @id
             ORDER BY p.code, n.code
            """,
            new { id = shiftId }, transaction: _uow.Transaction, cancellationToken: ct))).ToList();

        var tanks = (await conn.QueryAsync<TankView>(new CommandDefinition(
            """
            SELECT t.id AS TankId, t.code, pr.code AS ProductCode,
                   -- The book AS AT THIS SHIFT'S CLOSE, not now. The close posts
                   -- the shift's sales and stamps closed_at with the same now()
                   -- in one transaction, so this includes them and excludes
                   -- every later shift. It read fn_book_stock(t.id) -- today's
                   -- book -- so every PAST shift compared its old dip against
                   -- the tank as it stands now: a variance of nothing real.
                   fn_book_stock(t.id, COALESCE(s.closed_at, now())) AS BookLitres,
                   -- Capacity, so the close screen can draw a fill bar. A litre
                   -- figure alone cannot say whether a tank is nearly empty, and
                   -- that is the thing the eye should catch before it reads.
                   t.nominal_litres AS NominalLitres,
                   t.safe_fill      AS SafeFill,
                   t.dead_stock     AS DeadStock,
                   d.product_litres    AS ActualLitres,
                   -- What the close screen reconciles from: the shift's own opening
                   -- dip and what went in during it. It showed the book as the
                   -- "opening dip", so a blank closing dip read as the whole tank lost.
                   o.product_litres    AS OpeningLitres,
                   rcv.litres          AS ReceivedLitres,
                   -- The change since this tank's previous close, not the standing gap (430).
                   fn_close_variance(t.id, d.product_litres, COALESCE(s.closed_at, now()), s.id) AS VarianceLitres,
                   CASE WHEN sold.litres > 0
                        THEN round((fn_close_variance(t.id, d.product_litres, COALESCE(s.closed_at, now()), s.id))
                                   / sold.litres * 100, 4) END AS VariancePct,
                   CASE WHEN d.product_litres IS NULL THEN NULL
                        ELSE abs(fn_close_variance(t.id, d.product_litres, COALESCE(s.closed_at, now()), s.id))
                             <= CASE WHEN s.is_depot_day
                                     THEN COALESCE(pol.depot_variance_litres, pol.shift_variance_litres)
                                     ELSE pol.shift_variance_litres END
                   END AS WithinTolerance
              FROM tank t
              JOIN product pr ON pr.id = t.product_id
              JOIN shift s ON s.id = @id
              JOIN tenant_policy pol ON pol.tenant_id = t.tenant_id
              LEFT JOIN LATERAL (
                SELECT product_litres FROM dip_reading
                 WHERE tank_id = t.id AND shift_id = @id AND context = 'SHIFT_CLOSE'
                 ORDER BY captured_at DESC LIMIT 1) d ON TRUE
              LEFT JOIN LATERAL (
                SELECT product_litres FROM dip_reading
                 WHERE tank_id = t.id AND shift_id = @id AND context = 'SHIFT_OPEN'
                 ORDER BY captured_at, id LIMIT 1) o ON TRUE
              LEFT JOIN LATERAL (
                SELECT COALESCE(SUM(fm.litres), 0) AS litres
                  FROM fuel_movement fm
                 WHERE fm.shift_id = @id AND fm.tank_id = t.id AND fm.kind = 'DELIVERY_IN') rcv ON TRUE
              LEFT JOIN LATERAL (
                SELECT COALESCE(SUM(md.litres), 0) AS litres
                  FROM meter_event me
                  JOIN metered_disposition md
                    ON md.meter_event_id = me.id AND md.kind = 'SALE'
                 WHERE me.shift_id = @id AND me.tank_id = t.id) sold ON TRUE
             -- (1280) and a tank another site owns that this station draws from
             WHERE (t.site_id = s.site_id OR t.shared_site_id = s.site_id) AND t.is_active
             ORDER BY t.code
            """,
            new { id = shiftId }, transaction: _uow.Transaction, cancellationToken: ct))).ToList();

        var cashUps = (await conn.QueryAsync<CashUpView>(new CommandDefinition(
            """
            SELECT v.cash_up_id AS CashUpId, v.staff_id AS StaffId, v.full_name AS FullName,
                   v.status AS Status, v.sales_value AS SalesValue,
                   v.cash_declared AS CashDeclared,
                   v.electronic_declared AS ElectronicDeclared,
                   v.credit_total AS CreditTotal, v.discount_total AS DiscountTotal,
                   v.shortage_raised AS ShortageRaised, v.overage_raised AS OverageRaised,
                   v.shortage_raised - v.overage_raised AS Unallocated,
                   (v.shortage_raised = 0 AND v.overage_raised = 0) AS IsBalanced,
                   COALESCE(l.metered, 0) AS MeteredLitres, COALESCE(l.tests, 0) AS TestLitres,
                   COALESCE(l.own, 0) AS OwnUseLitres, COALESCE(l.rtt, 0) AS ReturnedLitres,
                   COALESCE(l.sold, 0) AS SoldLitres,
                   COALESCE(m.fuel, 0) AS FuelValue, COALESCE(m.shop, 0) AS ShopValue,
                   COALESCE(m.momo, 0) AS MobileMoney, COALESCE(m.card, 0) AS CardAndVouchers,
                   COALESCE(m.agreed, 0) AS AgreedPrices,
                   COALESCE(m.drops, 0) AS CashDropped, COALESCE(m.at_close, 0) AS CashAtClose,
                   COALESCE(m.rounding, 0) AS Rounding,
                   COALESCE(m.fuel, 0) + COALESCE(m.shop, 0) - COALESCE(m.momo, 0) - COALESCE(m.card, 0)
                     - v.credit_total - COALESCE(m.agreed, 0) - v.discount_total - COALESCE(m.drops, 0)
                     - COALESCE(m.rounding, 0) AS ExpectedCash
              FROM v_cash_up_position v
              LEFT JOIN LATERAL (
                SELECT SUM(me.gross_litres) AS metered,
                       SUM((SELECT COALESCE(SUM(md.litres), 0) FROM metered_disposition md WHERE md.meter_event_id = me.id AND md.kind = 'PUMP_TEST')) AS tests,
                       SUM((SELECT COALESCE(SUM(md.litres), 0) FROM metered_disposition md WHERE md.meter_event_id = me.id AND md.kind = 'OWN_USE')) AS own,
                       SUM((SELECT COALESCE(SUM(md.litres), 0) FROM metered_disposition md WHERE md.meter_event_id = me.id AND md.kind = 'RTT')) AS rtt,
                       SUM((SELECT COALESCE(SUM(md.litres), 0) FROM metered_disposition md WHERE md.meter_event_id = me.id AND md.kind = 'SALE')) AS sold
                  FROM meter_event me JOIN nozzle_assignment na ON na.id = me.assignment_id
                 WHERE me.shift_id = v.shift_id AND na.attendant_id = v.staff_id) l ON true
              LEFT JOIN LATERAL (
                SELECT SUM(mm.amount) FILTER (WHERE mm.entry = 'SALE' AND mm.dry_sale_id IS NULL) AS fuel,
                       SUM(mm.amount) FILTER (WHERE mm.entry = 'SALE' AND mm.dry_sale_id IS NOT NULL) AS shop,
                       -SUM(mm.amount) FILTER (WHERE mm.settlement = 'MOBILE_MONEY') AS momo,
                       -SUM(mm.amount) FILTER (WHERE mm.settlement IN ('CARD', 'VOUCHER')) AS card,
                       -SUM(mm.amount) FILTER (WHERE mm.settlement = 'PRICE_AGREEMENT') AS agreed,
                       -SUM(mm.amount) FILTER (WHERE mm.settlement = 'CASH' AND mm.reference LIKE 'DROP %') AS drops,
                       -SUM(mm.amount) FILTER (WHERE mm.settlement = 'CASH' AND COALESCE(mm.reference, '') NOT LIKE 'DROP %') AS at_close,
                       -SUM(mm.amount) FILTER (WHERE mm.settlement = 'ROUNDING') AS rounding
                  FROM money_movement mm WHERE mm.cash_up_id = v.cash_up_id) m ON true
             WHERE v.shift_id = @id ORDER BY v.full_name
            """,
            new { id = shiftId }, transaction: _uow.Transaction, cancellationToken: ct))).ToList();

        var tolerance = await conn.ExecuteScalarAsync<decimal?>(new CommandDefinition(
            "SELECT tp.meter_pair_tolerance_litres FROM tenant_policy tp JOIN shift s ON s.tenant_id = tp.tenant_id WHERE s.id = @id",
            new { id = shiftId }, transaction: _uow.Transaction, cancellationToken: ct));
        return new ShiftDetail(shift, assignments, tanks, cashUps) { MeterToleranceLitres = tolerance ?? 1 };
    }

    /// <summary>
    /// Shifts by state. The approvals queue is the caller that matters — a
    /// manager needs a list of what is waiting on their signature, and without
    /// one, declared shifts sit unapproved until somebody remembers.
    /// </summary>
    public async Task<IReadOnlyList<ShiftSummary>> ListAsync(string? state, int days,
                                                             CancellationToken ct)
    {
        var conn = await _uow.ConnectionAsync(ct);
        return (await conn.QueryAsync<ShiftSummary>(new CommandDefinition(
            """
            SELECT s.id, s.business_date AS BusinessDate, s.label, s.segment,
                   s.state::text AS State, s.closed_reason::text AS ClosedReason,
                   (SELECT full_name FROM staff WHERE id = s.closed_by) AS ClosedByName,
                   s.opened_at AS OpenedAt, s.closed_at AS ClosedAt,
                   op.full_name AS OpenedByName,
                   COALESCE(sales.value, 0)  AS SalesValue,
                   COALESCE(sales.litres, 0) AS SalesLitres,
                   COALESCE(ex.n, 0)         AS OpenExceptions
              FROM shift s
              JOIN staff op ON op.id = s.opened_by
              -- LATERAL: totals for THESE shifts only. This grouped every
              -- meter event and every exception in the company's history on
              -- every call, then joined the few rows it needed -- a query that
              -- grew slower every day. Per shift it uses meter_event(shift_id)
              -- and exception_flag(shift_id).
              LEFT JOIN LATERAL (
                SELECT SUM(round(md.litres * md.unit_price, 2)) AS value,
                       SUM(md.litres)                 AS litres
                  FROM meter_event me
                  JOIN metered_disposition md
                    ON md.meter_event_id = me.id AND md.kind = 'SALE'
                 WHERE me.shift_id = s.id) sales ON true
              LEFT JOIN LATERAL (
                SELECT count(*) AS n FROM exception_flag
                 WHERE shift_id = s.id AND resolved_at IS NULL) ex ON true
             WHERE s.site_id = @site
               AND (@state::text IS NULL OR s.state::text = @state)
               AND s.business_date > current_date - @days
             ORDER BY s.business_date DESC, s.label, s.segment
             LIMIT 100
            """,
            new { site = _user.SiteId, state, days },
            transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }

    // Who sees every station's and depot's shifts (as BooksService).
    private static readonly HashSet<string> CompanyWide =
        new(StringComparer.OrdinalIgnoreCase) { "HEAD_OFFICE", "AUDITOR", "SYSTEM_ADMIN" };

    /// <summary>
    /// Every closed shift in a period with its money and its tanks, in ONE
    /// query. The shift report used to fetch each shift's full detail
    /// separately -- forty requests for a fortnight.
    /// </summary>
    /// <remarks>
    /// Variance is dip minus book AS AT THE CLOSE, the same reading as the
    /// shift detail: the close posts the sales and stamps closed_at with one
    /// now(), so the book then includes this shift and excludes later ones.
    /// </remarks>
    /// <param name="days">How far back.</param>
    /// <param name="siteId">Head office and auditors: one site; omitted, all of them.</param>
    /// <param name="ct">Cancellation.</param>
    public async Task<IReadOnlyList<ShiftReportRow>> ReportAsync(int days, Guid? siteId, CancellationToken ct)
    {
        // Money by attendant: whoever closes shifts, or can read reports.
        if (!_user.Can("report.view") && !_user.Can("shift.close"))
            throw new DomainException("FORBIDDEN", "This needs report.view or shift.close.", 403);
        var conn = await _uow.ConnectionAsync(ct);
        return (await conn.QueryAsync<ShiftReportRow>(new CommandDefinition(
            """
            SELECT s.id AS Id, s.business_date AS BusinessDate, s.label AS Label,
                   s.state::text AS State, op.full_name AS OpenedByName, si.name AS SiteName,
                   s.closed_reason::text AS ClosedReason, (SELECT full_name FROM staff WHERE id = s.closed_by) AS ClosedByName,
                   COALESCE(sales.value, 0)  AS SalesValue,
                   COALESCE(sales.litres, 0) AS SalesLitres,
                   COALESCE(cu.shop, 0)      AS ShopValue,
                   COALESCE(ex.n, 0)         AS OpenExceptions,
                   COALESCE(cu.cash, 0)      AS CashDeclared,
                   COALESCE(cu.elec, 0)      AS ElectronicDeclared,
                   COALESCE(cu.credit, 0)    AS CreditTotal,
                   COALESCE(cu.agreed, 0)    AS PriceAgreementTotal,
                   COALESCE(cu.disc, 0)      AS DiscountTotal,
                   COALESCE(cu.short, 0)     AS ShortageRaised,
                   COALESCE(cu.over, 0)      AS OverageRaised,
                   COALESCE(v.variance, 0)   AS VarianceLitres,
                   -- The books' own figure once the shift is approved: its journal's
                   -- stock gains and losses (5100), a loss positive there. Before
                   -- approval, the tanks' average cost.
                   COALESCE(-(SELECT SUM(l.amount) FROM gl_line l
                                JOIN gl_journal j ON j.id = l.journal_id
                                JOIN gl_account a ON a.id = l.account_id
                               WHERE j.source = 'shift' AND j.source_id = (SELECT s.id::text) AND a.code = '5100'
                                 AND j.reverses_id IS NULL
                                 AND NOT EXISTS (SELECT 1 FROM gl_journal r WHERE r.reverses_id = j.id)),
                            v.value, 0)      AS VarianceValue,
                   -- Each fuel on its own: litres and value sold (the same lines as
                   -- the totals) and its tanks' gain or loss. Sums to the totals.
                   (SELECT COALESCE(jsonb_agg(g ORDER BY g.code), '[]'::jsonb)::text FROM (
                      SELECT p.code,
                             COALESCE(gs.litres, 0) AS litres,
                             COALESCE(gs.value, 0)  AS value,
                             COALESCE((v.by_code ->> p.code)::numeric, 0) AS "varianceLitres"
                        FROM product p
                        LEFT JOIN (SELECT t.product_id, SUM(md.litres) AS litres,
                                          SUM(round(md.litres * md.unit_price, 2)) AS value
                                     FROM meter_event me
                                     JOIN metered_disposition md ON md.meter_event_id = me.id AND md.kind = 'SALE'
                                     JOIN tank t ON t.id = me.tank_id
                                    WHERE me.shift_id = s.id GROUP BY t.product_id) gs ON gs.product_id = p.id
                       WHERE gs.product_id IS NOT NULL OR v.by_code ? p.code) g) AS GradesJson
              FROM shift s
              JOIN staff op ON op.id = s.opened_by
              JOIN site si ON si.id = s.site_id
              -- LATERAL: totals for THESE shifts only. This grouped every
              -- meter event and every exception in the company's history on
              -- every call, then joined the few rows it needed -- a query that
              -- grew slower every day. Per shift it uses meter_event(shift_id)
              -- and exception_flag(shift_id).
              LEFT JOIN LATERAL (
                -- Rounded line by line, as each attendant is charged (fn_close_shift).
                SELECT SUM(round(md.litres * md.unit_price, 2)) AS value,
                       SUM(md.litres)                 AS litres
                  FROM meter_event me
                  JOIN metered_disposition md
                    ON md.meter_event_id = me.id AND md.kind = 'SALE'
                 WHERE me.shift_id = s.id) sales ON true
              LEFT JOIN LATERAL (
                SELECT count(*) AS n FROM exception_flag
                 WHERE shift_id = s.id AND resolved_at IS NULL) ex ON true
              LEFT JOIN LATERAL (
                SELECT -SUM(m.amount) FILTER (WHERE m.settlement = 'CASH') AS cash,
                       -SUM(m.amount) FILTER (WHERE m.settlement IN ('MOBILE_MONEY', 'CARD', 'VOUCHER')) AS elec,
                       -SUM(m.amount) FILTER (WHERE m.settlement = 'CREDIT') AS credit,
                       -SUM(m.amount) FILTER (WHERE m.settlement = 'PRICE_AGREEMENT') AS agreed,
                       -SUM(m.amount) FILTER (WHERE m.settlement = 'DISCOUNT') AS disc,
                       -SUM(m.amount) FILTER (WHERE m.settlement = 'SHORTAGE') AS short,
                       SUM(m.amount) FILTER (WHERE m.settlement = 'OVERAGE') AS over,
                       SUM(m.amount) FILTER (WHERE m.entry = 'SALE' AND m.dry_sale_id IS NOT NULL) AS shop
                  FROM money_movement m WHERE m.shift_id = s.id) cu ON true
              LEFT JOIN LATERAL (
                -- What THIS shift lost: the change since the tank's previous close
                -- (430), and what it is worth at the tank's average cost. Each
                -- tank once: the totals and the per-fuel figures (by_code) come
                -- from the same rows. Each fuel recomputed them, which was most
                -- of the time this report took.
                SELECT SUM(pp.var) AS variance, SUM(pp.val) AS value,
                       COALESCE(jsonb_object_agg(pp.code, pp.var), '{}'::jsonb) AS by_code
                  FROM (SELECT pr.code, SUM(x.var) AS var, SUM(round(x.var * x.cost, 2)) AS val
                          FROM (SELECT d.tank_id,
                                       fn_close_variance(d.tank_id, d.product_litres, s.closed_at, s.id) AS var,
                                       COALESCE(fn_weighted_avg_cost(d.tank_id, s.closed_at), 0) AS cost
                                  FROM dip_reading d
                                 WHERE d.shift_id = s.id AND d.context = 'SHIFT_CLOSE') x
                          JOIN tank t ON t.id = x.tank_id
                          JOIN product pr ON pr.id = t.product_id
                         GROUP BY pr.code) pp) v ON true
             -- A station sees its own shifts; head office and auditors every
             -- station's and depot's (or one, when asked). This read only the
             -- signed-in user's site, so head office -- whose site is the head
             -- office -- always got an empty report.
             WHERE (@site::uuid IS NULL OR s.site_id = @site) AND s.state <> 'OPEN'
               AND s.business_date > current_date - @days
             ORDER BY s.business_date DESC, s.opened_at DESC
             LIMIT 500
            """,
            new { site = CompanyWide.Contains(_user.Role) ? siteId : _user.SiteId, days },
            transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }

    public async Task<ShiftSummary?> CurrentAsync(CancellationToken ct)
    {
        var conn = await _uow.ConnectionAsync(ct);
        return await conn.QuerySingleOrDefaultAsync<ShiftSummary>(new CommandDefinition(
            """
            SELECT s.id, s.business_date AS BusinessDate, s.label, s.segment,
                   s.state::text AS State, s.closed_reason::text AS ClosedReason,
                   (SELECT full_name FROM staff WHERE id = s.closed_by) AS ClosedByName,
                   s.opened_at AS OpenedAt, s.closed_at AS ClosedAt,
                   op.full_name AS OpenedByName, 0 AS SalesValue, 0 AS SalesLitres,
                   0 AS OpenExceptions
              FROM shift s JOIN staff op ON op.id = s.opened_by
             WHERE s.site_id = @site AND s.state IN ('OPEN','COUNTING')
            """,
            new { site = _user.SiteId }, transaction: _uow.Transaction, cancellationToken: ct));
    }

    private static readonly HashSet<string> AllowedReasons = new(StringComparer.OrdinalIgnoreCase)
        { "SCHEDULED", "PRICE_CHANGE", "STOCK_TAKE", "DELIVERY", "INCIDENT", "HANDOVER", "AUDIT" };


    /// <summary>
    /// One pump, shift by shift: who held each nozzle, both meters at the
    /// start and end of their holding, litres by each meter and the gap between
    /// them. The meter events are the close's own record, so these are the
    /// figures every shift report and statement was built from.
    /// </summary>
    public async Task<PumpHistory> PumpHistoryAsync(Guid? siteId, string pump, int days, CancellationToken ct)
    {
        // Whoever reads pumps: a supervisor runs them, a manager or head office reports on them.
        if (!_user.Can("report.view")) Require("shift.close");
        var conn = await _uow.ConnectionAsync(ct);
        var site = siteId ?? _user.SiteId;
        if (site == Guid.Empty)
            throw new DomainException("SITE_REQUIRED", "Choose the station whose pump to show.");
        var ok = await conn.ExecuteScalarAsync<bool>(new CommandDefinition(
            "SELECT fn_station_scope_ok(@site)", new { site }, transaction: _uow.Transaction, cancellationToken: ct));
        if (!ok)
            throw new DomainException("OTHER_STATION",
                "That belongs to another station. Only its own people, or head office, can see it.", 403);
        var head = await conn.QuerySingleOrDefaultAsync<PumpHistory>(new CommandDefinition(
            """
            SELECT pu.id AS PumpId, pu.code AS PumpCode, pu.make AS Make, pu.serial_no AS SerialNo,
                   si.name AS SiteName,
                   -- The company's rule for how far the two meters may differ.
                   COALESCE((SELECT tp.meter_pair_tolerance_litres FROM tenant_policy tp
                              WHERE tp.tenant_id = pu.tenant_id), 1) AS ToleranceLitres
              FROM pump pu JOIN site si ON si.id = pu.site_id
             WHERE pu.site_id = @site AND pu.code = @pump
            """, new { site, pump }, transaction: _uow.Transaction, cancellationToken: ct))
            ?? throw new DomainException("NOT_FOUND", $"There is no pump {pump} at this station.", 404);
        head.SetRows((await conn.QueryAsync<PumpHistoryRow>(new CommandDefinition(
            """
            SELECT sh.id AS ShiftId, sh.business_date::text AS BusinessDate, sh.label AS ShiftLabel,
                   sh.state::text AS ShiftState,
                   n.code AS NozzleCode, pr.code AS ProductCode, st.full_name AS AttendantName,
                   o.volume_totalizer AS OpeningManual, c.volume_totalizer AS ClosingManual,
                   o.electronic_totalizer AS OpeningElectronic, c.electronic_totalizer AS ClosingElectronic,
                   me.gross_litres AS ManualLitres, me.electronic_litres AS ElectronicLitres,
                   me.divergence_litres AS DivergenceLitres, c.difference_reason AS Reason,
                   me.rolled_over AS RolledOver
              FROM meter_event me
              JOIN nozzle n ON n.id = me.nozzle_id
              JOIN shift sh ON sh.id = me.shift_id
              JOIN tank t ON t.id = me.tank_id
              JOIN product pr ON pr.id = t.product_id
              JOIN nozzle_assignment na ON na.id = me.assignment_id
              JOIN staff st ON st.id = na.attendant_id
              JOIN meter_reading o ON o.id = me.opening_reading_id
              LEFT JOIN meter_reading c ON c.id = me.closing_reading_id
             WHERE n.pump_id = @pumpId
               AND sh.business_date >= (now() AT TIME ZONE 'UTC')::date - @days
             ORDER BY sh.business_date DESC, sh.opened_at DESC, n.code, o.captured_at
            """, new { pumpId = head.PumpId, days = Math.Clamp(days, 1, 92) },
            transaction: _uow.Transaction, cancellationToken: ct))).ToList());
        return head;
    }

    /// <summary>
    /// Every shilling an attendant handed in, split by how it arrived.
    ///
    /// The close screen already collects this -- cash, MTN, Airtel, Visa -- but
    /// nothing showed it back afterwards, so "what did Moses hand in on Tuesday"
    /// had no answer once the shift was closed. That is the question a dealer
    /// asks when a mobile money statement does not match the books, and the
    /// channel is recorded precisely so it can be answered.
    ///
    /// Grouped by attendant then channel, because reconciling an Airtel
    /// statement means adding up Airtel across attendants, and querying one
    /// attendant means reading down their column.
    /// </summary>
    public async Task<IReadOnlyList<AttendantTenderRow>> TendersAsync(Guid shiftId,
                                                                      CancellationToken ct)
    {
        var conn = await _uow.ConnectionAsync(ct);
        await StationScope.RequireShiftAsync(conn, _uow, shiftId, ct);
        return (await conn.QueryAsync<AttendantTenderRow>(new CommandDefinition(
            """
            SELECT c.id AS CashUpId, st.full_name AS AttendantName,
                   st.employee_no AS EmployeeNo,
                   st.employee_no AS EmployeeNo,
                   m.settlement::text AS Settlement,
                   pc.code AS ChannelCode, pc.name AS ChannelName,
                   pc.till_number AS TillNumber,
                   -- Settlements are stored negative: they reduce what is owed.
                   -- A person reading a statement wants the amount handed in.
                   abs(m.amount) AS Amount,
                   m.reference AS Reference
              FROM money_movement m
              JOIN cash_up c ON c.id = m.cash_up_id
              JOIN staff st  ON st.id = c.staff_id
              LEFT JOIN payment_channel pc ON pc.id = m.channel_id
             WHERE c.shift_id = @shift AND m.entry = 'SETTLEMENT'
             ORDER BY st.full_name, m.settlement::text, pc.code
            """,
            new { shift = shiftId },
            transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }

    private void Require(string permission)
    {
        if (!_user.IsAuthenticated)
            throw new DomainException("UNAUTHENTICATED", "Sign in to continue.", 401);

        if (string.IsNullOrEmpty(_user.Role))
            throw new DomainException("NO_ROLE",
                "Your session carries no role, so nothing can be authorised. "
                + "Sign out and in again; if it persists, this is a server fault, "
                + "not a permissions one.", 403);

        if (!_user.Can(permission))
            throw new DomainException("FORBIDDEN",
                string.IsNullOrEmpty(_user.Role)
                    ? "Your session does not carry a role, so nothing can be authorised."
                    : $"A {_user.Role.ToLowerInvariant()} cannot do that.", 403);
    }
}

/// <summary>A pump and its nozzles' holdings, newest first.</summary>
public sealed class PumpHistory
{
    public Guid PumpId { get; set; }
    public string PumpCode { get; set; } = "";
    public string? Make { get; set; }
    public string? SerialNo { get; set; }
    public string SiteName { get; set; } = "";
    /// <summary>How far the two meters may differ, in litres (company policy).</summary>
    public decimal ToleranceLitres { get; set; }
    /// <summary>The holdings, filled from a second query (not a column of the first).</summary>
    public IReadOnlyList<PumpHistoryRow> Rows => _rows;
    private IReadOnlyList<PumpHistoryRow> _rows = Array.Empty<PumpHistoryRow>();
    internal void SetRows(IReadOnlyList<PumpHistoryRow> rows) => _rows = rows;
}

/// <summary>One person's holding of one nozzle in one shift, by both meters.</summary>
public sealed class PumpHistoryRow
{
    public Guid ShiftId { get; set; }
    public string BusinessDate { get; set; } = "";
    public string ShiftLabel { get; set; } = "";
    public string ShiftState { get; set; } = "";
    public string NozzleCode { get; set; } = "";
    public string ProductCode { get; set; } = "";
    public string AttendantName { get; set; } = "";
    public decimal OpeningManual { get; set; }
    public decimal? ClosingManual { get; set; }
    public decimal? OpeningElectronic { get; set; }
    public decimal? ClosingElectronic { get; set; }
    public decimal ManualLitres { get; set; }
    public decimal? ElectronicLitres { get; set; }
    public decimal? DivergenceLitres { get; set; }
    public string? Reason { get; set; }
    public bool RolledOver { get; set; }
}
