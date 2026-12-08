using Dapper;
using Fcms.Api.Common;
using Fcms.Api.Infrastructure;
using Npgsql;

namespace Fcms.Api.Features.Accounts;

// Dapper targets: classes with settable properties (docs/DAPPER.md).
public sealed class OpeningSite
{
    public Guid Id { get; set; }
    public string Code { get; set; } = "";
    public string Name { get; set; } = "";
}

public sealed class OpeningTank
{
    public Guid TankId { get; set; }
    public Guid SiteId { get; set; }
    public string SiteName { get; set; } = "";
    public string TankCode { get; set; } = "";
    public string ProductName { get; set; } = "";
    public decimal NominalLitres { get; set; }
    public bool HasHistory { get; set; }
    public decimal? Litres { get; set; }
    public decimal? UnitCost { get; set; }
    public string? AsOf { get; set; }
    public string? RecordedByName { get; set; }
}

public sealed class OpeningItem
{
    public Guid ItemId { get; set; }
    public string Sku { get; set; } = "";
    public string Name { get; set; } = "";
    public bool HasHistory { get; set; }
    public decimal? Qty { get; set; }
    public decimal? UnitCost { get; set; }
    public string? AsOf { get; set; }
}

public sealed class OpeningParty
{
    public Guid PartyId { get; set; }
    public string Code { get; set; } = "";
    public string Name { get; set; } = "";
    public Guid? SiteId { get; set; }
    public string? SiteName { get; set; }
}

public sealed class OpeningAccount
{
    public Guid Id { get; set; }
    public string Kind { get; set; } = "";
    public Guid PartyId { get; set; }
    public string PartyCode { get; set; } = "";
    public string PartyName { get; set; } = "";
    public Guid SiteId { get; set; }
    public string SiteName { get; set; } = "";
    public string AsOf { get; set; } = "";
    public decimal Amount { get; set; }
    public string Reference { get; set; } = "";
    public string RecordedByName { get; set; } = "";
    public DateTime RecordedAt { get; set; }
    public DateTime? VoidedAt { get; set; }
    public string? VoidReason { get; set; }
}

public sealed class OpeningOverview
{
    public List<OpeningSite> Sites { get; set; } = new();
    public Guid? ShopSiteId { get; set; }
    public List<OpeningTank> Tanks { get; set; } = new();
    public List<OpeningItem> Items { get; set; } = new();
    public List<OpeningParty> Customers { get; set; } = new();
    public List<OpeningParty> Suppliers { get; set; } = new();
    public List<OpeningAccount> Accounts { get; set; } = new();
}

public record RecordOpeningFuel(Guid TankId, decimal Litres, decimal UnitCost, DateOnly AsOf);
public record RecordOpeningItem(Guid SiteId, Guid ItemId, decimal Qty, decimal UnitCost, DateOnly AsOf);
public record RecordOpeningAccount(string Kind, Guid PartyId, Guid? SiteId, DateOnly AsOf, decimal Amount, string Reference);
public record VoidOpening(string Reason);

/// <summary>
/// What a company brings with it on its first day: fuel in the tanks, goods
/// on the shelves, what customers owe and what is owed to suppliers.
///
/// The rules (a cost above zero, no history yet, one live opening per
/// account, dated before the account's first entry) are the database's, in
/// fn_record_opening_*; their messages reach the screen unchanged. This class
/// decides who may and which sites they may touch: head office and
/// administrators the company, an accountant their own site.
/// </summary>
public sealed class OpeningBalanceService
{
    private static readonly HashSet<string> CompanyWide =
        new(StringComparer.OrdinalIgnoreCase) { "HEAD_OFFICE", "SYSTEM_ADMIN" };

    private readonly IUnitOfWork _uow;
    private readonly ICurrentUser _user;

    public OpeningBalanceService(IUnitOfWork uow, ICurrentUser user) => (_uow, _user) = (uow, user);

    private bool SeesCompany => CompanyWide.Contains(_user.Role);

    /// <summary>null = every site of the company.</summary>
    private Guid? Scope(Guid? requested) => SeesCompany ? requested : _user.SiteId;

    public async Task<OpeningOverview> OverviewAsync(Guid? site, CancellationToken ct)
    {
        Require();
        var scope = Scope(site);
        var conn = await _uow.ConnectionAsync(ct);
        var o = new OpeningOverview();

        o.Sites = (await conn.QueryAsync<OpeningSite>(new CommandDefinition(
            """
            SELECT s.id AS Id, s.code AS Code, s.name AS Name
              FROM site s
             WHERE s.kind <> 'HEAD_OFFICE' AND (@scope::uuid IS NULL OR s.id = @scope)
             ORDER BY s.code
            """, new { scope }, transaction: _uow.Transaction, cancellationToken: ct))).ToList();

        o.Tanks = (await conn.QueryAsync<OpeningTank>(new CommandDefinition(
            """
            SELECT t.id AS TankId, t.site_id AS SiteId, s.name AS SiteName, t.code AS TankCode,
                   p.name AS ProductName, t.nominal_litres AS NominalLitres,
                   EXISTS (SELECT 1 FROM fuel_movement m WHERE m.tank_id = t.id) AS HasHistory,
                   ob.litres AS Litres, ob.unit_cost AS UnitCost,
                   fn_business_date(t.site_id, ob.occurred_at)::text AS AsOf,
                   st.full_name AS RecordedByName
              FROM tank t
              JOIN site s ON s.id = t.site_id
              JOIN product p ON p.id = t.product_id
              LEFT JOIN LATERAL (SELECT m.litres, m.unit_cost, m.occurred_at, m.recorded_by FROM fuel_movement m
                                  WHERE m.tank_id = t.id AND m.kind = 'OPENING_BALANCE'
                                  ORDER BY m.occurred_at LIMIT 1) ob ON true
              LEFT JOIN staff st ON st.id = ob.recorded_by
             WHERE t.is_active AND (@scope::uuid IS NULL OR t.site_id = @scope)
             ORDER BY s.code, t.code
            """, new { scope }, transaction: _uow.Transaction, cancellationToken: ct))).ToList();

        // Shop stock is held per site, so it needs one site to show.
        o.ShopSiteId = scope ?? (o.Sites.Count == 1 ? o.Sites[0].Id : null);
        if (o.ShopSiteId is Guid shop)
        {
            o.Items = (await conn.QueryAsync<OpeningItem>(new CommandDefinition(
                """
                SELECT i.id AS ItemId, i.sku AS Sku, i.name AS Name,
                       EXISTS (SELECT 1 FROM dry_movement m WHERE m.item_id = i.id AND m.site_id = @shop) AS HasHistory,
                       ob.qty AS Qty, ob.unit_cost AS UnitCost,
                       fn_business_date(@shop, ob.occurred_at)::text AS AsOf
                  FROM dry_item i
                  LEFT JOIN LATERAL (SELECT m.qty, m.unit_cost, m.occurred_at FROM dry_movement m
                                      WHERE m.item_id = i.id AND m.site_id = @shop AND m.kind = 'OPENING_BALANCE'
                                      ORDER BY m.occurred_at LIMIT 1) ob ON true
                 WHERE i.is_active
                 ORDER BY i.name
                """, new { shop }, transaction: _uow.Transaction, cancellationToken: ct))).ToList();
        }

        o.Customers = (await conn.QueryAsync<OpeningParty>(new CommandDefinition(
            """
            SELECT c.id AS PartyId, c.code AS Code, c.name AS Name,
                   fn_customer_site(c.id) AS SiteId, s.name AS SiteName
              FROM credit_customer c
              LEFT JOIN site s ON s.id = fn_customer_site(c.id)
             WHERE c.is_active AND (@scope::uuid IS NULL OR fn_customer_site(c.id) = @scope)
             ORDER BY c.name
            """, new { scope }, transaction: _uow.Transaction, cancellationToken: ct))).ToList();

        o.Suppliers = (await conn.QueryAsync<OpeningParty>(new CommandDefinition(
            """
            SELECT su.id AS PartyId, su.code AS Code, su.name AS Name,
                   NULL::uuid AS SiteId, NULL::text AS SiteName
              FROM supplier su
             WHERE su.is_active
             ORDER BY su.name
            """, transaction: _uow.Transaction, cancellationToken: ct))).ToList();

        o.Accounts = (await conn.QueryAsync<OpeningAccount>(new CommandDefinition(
            """
            SELECT ob.id AS Id, ob.kind AS Kind,
                   COALESCE(ob.customer_id, ob.supplier_id) AS PartyId,
                   COALESCE(c.code, su.code) AS PartyCode, COALESCE(c.name, su.name) AS PartyName,
                   ob.site_id AS SiteId, s.name AS SiteName, ob.as_of::text AS AsOf,
                   ob.amount AS Amount, ob.reference AS Reference,
                   st.full_name AS RecordedByName, ob.recorded_at AS RecordedAt,
                   ob.voided_at AS VoidedAt, ob.void_reason AS VoidReason
              FROM opening_balance ob
              JOIN site s ON s.id = ob.site_id
              JOIN staff st ON st.id = ob.recorded_by
              LEFT JOIN credit_customer c ON c.id = ob.customer_id
              LEFT JOIN supplier su ON su.id = ob.supplier_id
             WHERE @scope::uuid IS NULL OR ob.site_id = @scope
             ORDER BY ob.voided_at IS NOT NULL, ob.kind, COALESCE(c.name, su.name), ob.recorded_at DESC
            """, new { scope }, transaction: _uow.Transaction, cancellationToken: ct))).ToList();

        return o;
    }

    public async Task<long> RecordFuelAsync(RecordOpeningFuel req, CancellationToken ct)
    {
        Require();
        var conn = await _uow.ConnectionAsync(ct);
        await OwnSiteAsync(conn, "SELECT site_id FROM tank WHERE id = @id", req.TankId, ct);
        return await conn.ExecuteScalarAsync<long>(new CommandDefinition(
            "SELECT fn_record_opening_fuel(@tank, @litres, @cost, @asOf::date)",
            new { tank = req.TankId, litres = req.Litres, cost = req.UnitCost, asOf = req.AsOf.ToDateTime(TimeOnly.MinValue) },
            transaction: _uow.Transaction, cancellationToken: ct));
    }

    public async Task<long> RecordItemAsync(RecordOpeningItem req, CancellationToken ct)
    {
        Require();
        if (!SeesCompany && req.SiteId != _user.SiteId)
            throw OtherSite();
        var conn = await _uow.ConnectionAsync(ct);
        return await conn.ExecuteScalarAsync<long>(new CommandDefinition(
            "SELECT fn_record_opening_item(@site, @item, @qty, @cost, @asOf::date)",
            new { site = req.SiteId, item = req.ItemId, qty = req.Qty, cost = req.UnitCost, asOf = req.AsOf.ToDateTime(TimeOnly.MinValue) },
            transaction: _uow.Transaction, cancellationToken: ct));
    }

    public async Task<Guid> RecordAccountAsync(RecordOpeningAccount req, CancellationToken ct)
    {
        Require();
        var kind = (req.Kind ?? "").Trim().ToUpperInvariant();
        var conn = await _uow.ConnectionAsync(ct);
        Guid? site = req.SiteId;
        if (kind == "CUSTOMER")
            await OwnSiteAsync(conn, "SELECT fn_customer_site(@id)", req.PartyId, ct);
        else if (!SeesCompany)
            site = _user.SiteId;   // an accountant records what their own site owes
        return await conn.ExecuteScalarAsync<Guid>(new CommandDefinition(
            "SELECT fn_record_opening_balance(@kind, @party, @site, @asOf::date, @amount, @reference)",
            new { kind, party = req.PartyId, site, asOf = req.AsOf.ToDateTime(TimeOnly.MinValue), amount = req.Amount, reference = req.Reference },
            transaction: _uow.Transaction, cancellationToken: ct));
    }

    public async Task VoidAsync(Guid id, VoidOpening req, CancellationToken ct)
    {
        Require();
        var conn = await _uow.ConnectionAsync(ct);
        await OwnSiteAsync(conn, "SELECT site_id FROM opening_balance WHERE id = @id", id, ct);
        await conn.ExecuteAsync(new CommandDefinition(
            "SELECT fn_void_opening_balance(@id, @reason)",
            new { id, reason = req.Reason },
            transaction: _uow.Transaction, cancellationToken: ct));
    }

    /// <summary>An accountant works on their own site's records only.</summary>
    private async Task OwnSiteAsync(NpgsqlConnection conn, string sql, Guid id, CancellationToken ct)
    {
        var site = await conn.ExecuteScalarAsync<Guid?>(new CommandDefinition(
            sql, new { id }, transaction: _uow.Transaction, cancellationToken: ct));
        if (site is null)
            throw new DomainException("NOT_FOUND", "There is no such record, or it is not one this account can see.", 404);
        if (!SeesCompany && site != _user.SiteId)
            throw OtherSite();
    }

    private static DomainException OtherSite() =>
        new("OTHER_SITE", "That belongs to another site. Head office records openings for every site.", 403);

    private void Require()
    {
        if (!_user.IsAuthenticated)
            throw new DomainException("UNAUTHENTICATED", "Sign in to continue.", 401);
        if (!_user.Can("opening_balance.record"))
            throw new DomainException("FORBIDDEN",
                string.IsNullOrEmpty(_user.Role)
                    ? "Your session does not carry a role, so nothing can be authorised."
                    : $"A {_user.Role.ToLowerInvariant()} cannot record opening balances. Head office or an accountant can.", 403);
    }
}

public static class OpeningBalanceEndpoints
{
    public static void MapOpeningBalances(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api/opening-balances").RequireAuthorization();

        g.MapGet("/", async (Guid? site, OpeningBalanceService s, CancellationToken ct) =>
            Results.Ok(await s.OverviewAsync(site, ct)));

        g.MapPost("/fuel", async (RecordOpeningFuel req, OpeningBalanceService s, CancellationToken ct) =>
            Results.Ok(new { id = await s.RecordFuelAsync(req, ct) }));

        g.MapPost("/shop", async (RecordOpeningItem req, OpeningBalanceService s, CancellationToken ct) =>
            Results.Ok(new { id = await s.RecordItemAsync(req, ct) }));

        g.MapPost("/accounts", async (RecordOpeningAccount req, OpeningBalanceService s, CancellationToken ct) =>
            Results.Ok(new { id = await s.RecordAccountAsync(req, ct) }));

        g.MapPost("/accounts/{id:guid}/void", async (Guid id, VoidOpening req, OpeningBalanceService s, CancellationToken ct) =>
        {
            await s.VoidAsync(id, req, ct);
            return Results.Ok(new { voided = true });
        });
    }
}
