using Dapper;
using Fcms.Api.Common;
using Fcms.Api.Infrastructure;

namespace Fcms.Api.Features.Catalogue;

// ---------------------------------------------------------------------------
// Other income
// ---------------------------------------------------------------------------

/// <summary>Dapper target: class with settable properties. See docs/DAPPER.md.</summary>
public sealed class IncomeRow
{
    public Guid Id { get; set; }
    public DateOnly BusinessDate { get; set; }
    public string Site { get; set; } = "";
    public string Category { get; set; } = "";
    public string CategoryCode { get; set; } = "";
    public string Description { get; set; } = "";
    public decimal Quantity { get; set; }
    public decimal UnitPrice { get; set; }
    public decimal Amount { get; set; }
    public string Settlement { get; set; } = "";
    public string? Reference { get; set; }
    public string RecordedBy { get; set; } = "";
}

/// <summary>Dapper target: class with settable properties.</summary>
public sealed class IncomeCategoryRow
{
    public Guid Id { get; set; }
    public string Code { get; set; } = "";
    public string Name { get; set; } = "";
}

/// <summary>A new line of non-fuel income.</summary>
public record RecordIncome(
    Guid CategoryId, DateOnly BusinessDate, string Description,
    decimal Quantity, decimal UnitPrice, string Settlement, string? Reference);

// ---------------------------------------------------------------------------
// Fuel products
// ---------------------------------------------------------------------------

/// <summary>Dapper target: class with settable properties.</summary>
public sealed class ProductRow
{
    public Guid Id { get; set; }
    public string Code { get; set; } = "";
    public string Name { get; set; } = "";
    public decimal? PumpPrice { get; set; }
    /// <summary>The books' average cost of a litre in stock, weighted by stock.</summary>
    public decimal? CostPrice { get; set; }
    public decimal StockLitres { get; set; }
    public int TankCount { get; set; }
    public bool IsActive { get; set; }
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/// <summary>Dapper target: class with settable properties.</summary>
public sealed class SettingRow
{
    public string Key { get; set; } = "";
    public string Category { get; set; } = "";
    public string Label { get; set; } = "";
    public string Description { get; set; } = "";
    /// <summary>Written out, except money: Kind "money" carries Amount, and
    /// the screen writes it with the company's currency (lib/currency).</summary>
    public string Value { get; set; } = "";
    public string Kind { get; set; } = "";
    public decimal? Amount { get; set; }
    /// <summary>Where the rule bites, in the user's words.</summary>
    public string Where { get; set; } = "";
}

/// <summary>
/// What a station sells and how it is configured.
///
/// Three things that share one trait: they are reference data a manager
/// looks up far more often than they change it.
///
/// OTHER INCOME is kept out of every fuel figure on purpose. It carries no
/// litres, and folding it into fuel revenue would make a busy car wash look
/// like a more profitable forecourt per litre than it is.
///
/// SETTINGS are the trading policy, presented as settings. They are not a
/// separate key-value table: a tolerance that lives in `tenant_policy` AND in
/// a settings table has two sources of truth, and the database functions only
/// read one of them.
/// </summary>
public sealed class CatalogueService
{
    private static readonly HashSet<string> CompanyWide =
        new(StringComparer.OrdinalIgnoreCase) { "HEAD_OFFICE", "AUDITOR", "SYSTEM_ADMIN" };

    private readonly IUnitOfWork _uow;
    private readonly ICurrentUser _user;

    public CatalogueService(IUnitOfWork uow, ICurrentUser user)
        => (_uow, _user) = (uow, user);

    private void Require(string permission)
    {
        if (!_user.Can(permission))
            throw new DomainException("NOT_PERMITTED",
                $"This needs the {permission} permission.", 403);
    }

    public async Task<IReadOnlyList<IncomeRow>> IncomeAsync(DateOnly from, DateOnly to,
        CancellationToken ct)
    {
        Require("report.view");
        var conn = await _uow.ConnectionAsync(ct);

        return (await conn.QueryAsync<IncomeRow>(new CommandDefinition(
            """
            SELECT oi.id            AS Id,
                   oi.business_date AS BusinessDate,
                   si.name          AS Site,
                   ic.name          AS Category,
                   ic.code          AS CategoryCode,
                   oi.description   AS Description,
                   oi.quantity      AS Quantity,
                   oi.unit_price    AS UnitPrice,
                   oi.amount        AS Amount,
                   oi.settlement    AS Settlement,
                   oi.reference     AS Reference,
                   st.full_name     AS RecordedBy
              FROM other_income oi
              JOIN site si            ON si.id = oi.site_id
              JOIN income_category ic ON ic.id = oi.category_id
              JOIN staff st           ON st.id = oi.recorded_by
             WHERE oi.site_id = @site
               AND oi.business_date BETWEEN @from AND @to
             ORDER BY oi.business_date DESC, oi.recorded_at DESC
            """,
            new { site = _user.SiteId, from, to },
            transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }

    public async Task<IReadOnlyList<IncomeCategoryRow>> CategoriesAsync(CancellationToken ct)
    {
        var conn = await _uow.ConnectionAsync(ct);
        return (await conn.QueryAsync<IncomeCategoryRow>(new CommandDefinition(
            """
            SELECT id AS Id, code AS Code, name AS Name
              FROM income_category
             WHERE is_active
             ORDER BY name
            """,
            transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }

    /// <summary>
    /// Record non-fuel income.
    ///
    /// The amount is computed here rather than taken from the request, and the
    /// database checks it again. A client that sends quantity 3 at 5,000 and a
    /// total of 12,000 has made an error that should be refused, not silently
    /// corrected -- so the check constraint refuses it, and computing it here
    /// means an honest client never trips that check.
    /// </summary>
    public async Task<Guid> RecordIncomeAsync(RecordIncome req, CancellationToken ct)
    {
        Require("dry_sale.record");

        if (string.IsNullOrWhiteSpace(req.Description))
            throw new DomainException("DESCRIPTION_REQUIRED",
                "Say what the income was for. A line reading only an amount is "
                + "the kind an auditor cannot trace.", 422);

        var settlement = req.Settlement.ToUpperInvariant();
        if (settlement is not ("CASH" or "MOBILE_MONEY" or "CARD" or "ACCOUNT"))
            throw new DomainException("UNKNOWN_SETTLEMENT",
                "Settlement must be CASH, MOBILE_MONEY, CARD or ACCOUNT.", 422);

        var conn = await _uow.ConnectionAsync(ct);

        return await conn.ExecuteScalarAsync<Guid>(new CommandDefinition(
            """
            INSERT INTO other_income (tenant_id, site_id, category_id, business_date,
                                      description, quantity, unit_price, amount,
                                      settlement, reference, recorded_by)
            VALUES (@tenant, @site, @CategoryId, @BusinessDate,
                    @Description, @Quantity, @UnitPrice, round(@Quantity * @UnitPrice, 2),
                    @settlement, @Reference, @actor)
            RETURNING id
            """,
            new
            {
                tenant = _user.TenantId,
                site = _user.SiteId,
                req.CategoryId, req.BusinessDate, req.Description,
                req.Quantity, req.UnitPrice, settlement, req.Reference,
                actor = _user.StaffId,
            },
            transaction: _uow.Transaction, cancellationToken: ct));
    }

    /// <summary>Fuel products, with what is in the ground and the pump price.</summary>
    public async Task<IReadOnlyList<ProductRow>> ProductsAsync(CancellationToken ct)
    {
        Require("report.view");
        var conn = await _uow.ConnectionAsync(ct);

        return (await conn.QueryAsync<ProductRow>(new CommandDefinition(
            """
            SELECT p.id          AS Id,
                   p.code        AS Code,
                   p.name        AS Name,
                   -- A station's own price; head office, the latest across its
                   -- stations (it read head office's own, which has none: UGX 0).
                   (SELECT pc.new_price
                      FROM price_change pc
                     WHERE pc.product_id = p.id
                       AND (@site::uuid IS NULL OR pc.site_id = @site)
                       AND pc.status = 'EXECUTED'
                     ORDER BY pc.effective_from DESC
                     LIMIT 1)    AS PumpPrice,
                   -- What a litre in stock cost: the books' average, weighted by stock.
                   (SELECT round(SUM(fn_book_stock(t.id) * fn_gl_tank_avg(t.id)) / NULLIF(SUM(fn_book_stock(t.id)), 0), 2)
                      FROM tank t
                     WHERE t.product_id = p.id AND t.is_active
                       AND (@site::uuid IS NULL OR t.site_id = @site)) AS CostPrice,
                   -- A station's own tanks (it was shown the whole company's).
                   COALESCE((SELECT SUM(fn_book_stock(t.id))
                               FROM tank t
                              WHERE t.product_id = p.id AND t.is_active
                                AND (@site::uuid IS NULL OR t.site_id = @site)), 0) AS StockLitres,
                   (SELECT count(*) FROM tank t
                     WHERE t.product_id = p.id AND t.is_active
                       AND (@site::uuid IS NULL OR t.site_id = @site))::int AS TankCount,
                   p.is_active   AS IsActive
              FROM product p
             ORDER BY p.code
            """,
            new { site = CompanyWide.Contains(_user.Role) ? (Guid?)null : _user.SiteId },
            transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }

    /// <summary>
    /// The rules in force: every part of the trading policy that something
    /// enforces, in the words Administration uses, for anyone who reads
    /// reports. Read straight from `tenant_policy`, the row the checks read,
    /// so a rule shown here is the rule in force. Head office changes them on
    /// Administration; the people they judge can see them here. Fields the
    /// policy stores but nothing enforces are left out, as Administration
    /// leaves them out.
    /// </summary>
    public async Task<IReadOnlyList<SettingRow>> SettingsAsync(CancellationToken ct)
    {
        Require("report.view");
        var conn = await _uow.ConnectionAsync(ct);

        var p = await conn.QuerySingleOrDefaultAsync<PolicyValues>(new CommandDefinition(
            """
            SELECT shift_variance_pct          AS ShiftVariancePct,
                   shift_variance_litres       AS ShiftVarianceLitres,
                   depot_variance_pct          AS DepotVariancePct,
                   depot_variance_litres       AS DepotVarianceLitres,
                   monthly_variance_pct        AS MonthlyVariancePct,
                   pump_test_tolerance_pct     AS PumpTestTolerancePct,
                   water_alarm_mm              AS WaterAlarmMm,
                   water_alarm_litres          AS WaterAlarmLitres,
                   meter_pair_tolerance_litres AS MeterPairToleranceLitres,
                   dip_noise_litres            AS DipNoiseLitres,
                   transit_loss_pct            AS TransitLossPct,
                   post_decant_settle_min      AS PostDecantSettleMin,
                   cash_variance_alert         AS CashVarianceAlert,
                   attendant_cash_cap          AS AttendantCashCap,
                   max_shortage_carry          AS MaxShortageCarry,
                   allow_credit_sales          AS AllowCreditSales,
                   EXISTS (SELECT 1 FROM site WHERE kind = 'DEPOT') AS HasDepot
              FROM tenant_policy
            """,
            transaction: _uow.Transaction, cancellationToken: ct));

        if (p is null) return Array.Empty<SettingRow>();

        static string Pct(decimal v) => v.ToString("0.##") + "%";
        static string L(decimal v) => v.ToString("#,0.#") + " L";
        SettingRow R(string key, string cat, string label, string desc, string where, string value, string kind, decimal? amount = null) =>
            new() { Key = key, Category = cat, Label = label, Description = desc, Where = where, Value = value, Kind = kind, Amount = amount };

        var rows = new List<SettingRow>
        {
            R("shift_variance_pct", "Fuel stock", "Shift variance tolerance",
              "A tank further than this from the books at close, as a share of what it sold, is an exception.",
              "Closing a shift", Pct(p.ShiftVariancePct), "percent"),
            R("shift_variance_litres", "Fuel stock", "Most litres a shift may lose",
              "Beyond this it is an exception, whatever the percentage: on a busy day a large loss hides inside a small one.",
              "Closing a shift", L(p.ShiftVarianceLitres), "litres"),
            R("dip_noise_litres", "Fuel stock", "Dipstick noise",
              "A tank this close to the books is within what the stick can read, and is not raised however quiet the shift.",
              "Closing a shift", p.DipNoiseLitres is decimal dn ? L(dn) : "Not set", "litres"),
            R("monthly_variance_pct", "Fuel stock", "Monthly loss tolerance",
              "A grade losing more than this share of what it sold is shown in red on the reports.",
              "Management reports", Pct(p.MonthlyVariancePct), "percent"),
            R("water_alarm", "Fuel stock", "Water alarm",
              "Water above this in a tank raises a critical exception.",
              "Dipping a tank", p.WaterAlarmMm.ToString("0.#") + " mm or " + L(p.WaterAlarmLitres), "text"),
            R("meter_pair_tolerance_litres", "Meters", "Meters may disagree by",
              "Electronic against manual litres on each nozzle at a close. Beyond this the close needs a reason and goes to the manager flagged.",
              "Closing a shift", p.MeterPairToleranceLitres is decimal mp ? L(mp) : "1 L", "litres"),
            R("pump_test_tolerance_pct", "Meters", "Pump test tolerance",
              "A test can outside this means the pump needs calibrating.",
              "Pump tests", Pct(p.PumpTestTolerancePct), "percent"),
            R("transit_loss_pct", "Deliveries", "Allowed transit loss",
              "Between the depot note and the dips at the station.",
              "Receiving a delivery", Pct(p.TransitLossPct), "percent"),
            R("post_decant_settle_min", "Deliveries", "Settle after a delivery",
              "Dipping before fuel settles reads high.",
              "Receiving a delivery", p.PostDecantSettleMin + " minutes", "minutes"),
            R("cash_variance_alert", "Cash", "Cash variance alert",
              "A cash-up further off than this is flagged.",
              "Cashing up", p.CashVarianceAlert.ToString(System.Globalization.CultureInfo.InvariantCulture), "money", p.CashVarianceAlert),
            R("attendant_cash_cap", "Cash", "Most cash carried between drops",
              "Attendants drop cash in the safe, witnessed, before reaching this. A drop or a cash-up bigger than this shows someone carried too much, and is flagged.",
              "Cash drops and cashing up",
              p.AttendantCashCap is decimal cc && cc > 0 ? cc.ToString(System.Globalization.CultureInfo.InvariantCulture) : "Not checked",
              p.AttendantCashCap is decimal c2 && c2 > 0 ? "money" : "text", p.AttendantCashCap is decimal c3 && c3 > 0 ? c3 : null),
            R("max_shortage_carry", "Cash", "Most an attendant may owe",
              "Putting someone who owes more on a nozzle raises a warning. It does not stop them working.",
              "Opening a shift", p.MaxShortageCarry.ToString(System.Globalization.CultureInfo.InvariantCulture), "money", p.MaxShortageCarry),
            R("allow_credit_sales", "Credit", "Credit sales",
              "Fuel on account to trade customers.",
              "Recording a sale", p.AllowCreditSales ? "Allowed" : "Not allowed", "flag"),
        };
        if (p.HasDepot)
        {
            rows.Insert(2, R("depot_variance_pct", "Fuel stock", "Depot shift tolerance",
                "The same for a depot shift, as a share of what it loaded.",
                "Closing a depot day", p.DepotVariancePct is decimal dp ? Pct(dp) : "As the station (" + Pct(p.ShiftVariancePct) + ")", "percent"));
            rows.Insert(3, R("depot_variance_litres", "Fuel stock", "Most litres a depot shift may be off",
                "A depot loads tens of thousands of litres a day: a meter and a dip that agree to a few hundredths of a percent still differ by more than a forecourt's limit.",
                "Closing a depot day", p.DepotVarianceLitres is decimal dl ? L(dl) : "As the station (" + L(p.ShiftVarianceLitres) + ")", "litres"));
        }
        return rows;
    }

    /// <summary>Dapper target: class with settable properties.</summary>
    internal sealed class PolicyValues
    {
        public decimal ShiftVariancePct { get; set; }
        public decimal ShiftVarianceLitres { get; set; }
        public decimal? DepotVariancePct { get; set; }
        public decimal? DepotVarianceLitres { get; set; }
        public decimal MonthlyVariancePct { get; set; }
        public decimal PumpTestTolerancePct { get; set; }
        public decimal WaterAlarmMm { get; set; }
        public decimal WaterAlarmLitres { get; set; }
        public decimal? MeterPairToleranceLitres { get; set; }
        public decimal? DipNoiseLitres { get; set; }
        public decimal TransitLossPct { get; set; }
        public int PostDecantSettleMin { get; set; }
        public decimal CashVarianceAlert { get; set; }
        public decimal? AttendantCashCap { get; set; }
        public decimal MaxShortageCarry { get; set; }
        public bool AllowCreditSales { get; set; }
        public bool HasDepot { get; set; }
    }
}

/// <summary>Routes.</summary>
public static class CatalogueEndpoints
{
    public static void MapCatalogue(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api/v1").RequireAuthorization();

        g.MapGet("/income",
            async (DateOnly? from, DateOnly? to, CatalogueService s, CancellationToken ct) =>
            {
                var today = DateOnly.FromDateTime(DateTime.Today);
                return Results.Ok(await s.IncomeAsync(
                    from ?? new DateOnly(today.Year, today.Month, 1), to ?? today, ct));
            })
         .WithTags("Income").WithSummary("Non-fuel income in a period");

        g.MapGet("/income/categories",
            async (CatalogueService s, CancellationToken ct) =>
                Results.Ok(await s.CategoriesAsync(ct)))
         .WithTags("Income").WithSummary("The kinds of income a company takes");

        g.MapPost("/income",
            async (RecordIncome req, CatalogueService s, CancellationToken ct) =>
                Results.Ok(new { id = await s.RecordIncomeAsync(req, ct) }))
         .WithTags("Income").WithSummary("Record a line of non-fuel income");

        g.MapGet("/products",
            async (CatalogueService s, CancellationToken ct) =>
                Results.Ok(await s.ProductsAsync(ct)))
         .WithTags("Products").WithSummary("Fuel products with stock and pump price");

        g.MapGet("/settings",
            async (CatalogueService s, CancellationToken ct) =>
                Results.Ok(await s.SettingsAsync(ct)))
         .WithTags("Settings").WithSummary("The trading policy in force");
    }
}
