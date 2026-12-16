using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using System.Text;
using Dapper;
using Fcms.Api.Common;
using Fcms.Api.Infrastructure;
using Microsoft.IdentityModel.Tokens;
using Npgsql;

namespace Fcms.Api.Features.Auth;

/// <summary>Company: the sign-in code, needed only when the server holds more
/// than one company (GET /api/auth/sign-in-options says).</summary>
public record LoginRequest(string EmployeeNo, string Password, string? Company = null);
public record LoginResponse(string Token, DateTime ExpiresAt, Guid StaffId,
    string FullName, string Role, Guid SiteId, bool MustChangePassword,
    IReadOnlyCollection<string> Permissions);
public record ChangePasswordRequest(string CurrentPassword, string NewPassword);

public sealed class SignInOptions
{
    public bool AskCompany { get; set; }
}

public sealed class AuthService
{
    private readonly IUnitOfWork _uow;
    private readonly IConfiguration _cfg;
    private readonly ICurrentUser _user;
    private readonly ILogger<AuthService> _log;

    public AuthService(IUnitOfWork uow, IConfiguration cfg, ICurrentUser user,
                       ILogger<AuthService> log)
        => (_uow, _cfg, _user, _log) = (uow, cfg, user, log);

    /// <summary>Dapper target: a class with settable properties, so Dapper
/// assigns column by column instead of matching a whole constructor.
/// See docs/DAPPER.md for why that matters.</summary>
internal sealed class AuthRow
{
    public Guid StaffId { get; set; }
    public Guid TenantId { get; set; }
    public Guid? SiteId { get; set; }
    public string FullName { get; set; } = "";
    public string Role { get; set; } = "";
    public string PasswordHash { get; set; } = "";
    public bool MustChange { get; set; }
    public int FailedLogins { get; set; }
    public DateTime? LockedUntil { get; set; }
    public bool IsActive { get; set; }
}

    public async Task<LoginResponse> LoginAsync(LoginRequest req, string? ip, string? agent,
                                                CancellationToken ct)
    {
        var conn = await _uow.ConnectionAsync(ct);

        // fn_auth_lookup is SECURITY DEFINER, owned by fcms_auth. Login is the
        // one request that runs before a tenant is known, so it cannot be
        // filtered by tenant and therefore cannot run under RLS. That function
        // is deliberately the narrowest possible hole: it returns credential
        // fields for one employee number and can read nothing else.
        // (1020) On a server with several companies, an employee number is
        // only unique within one: HO01 is in every company. Without the
        // company, the lookup returned two rows and QuerySingleOrDefault threw,
        // so neither company's head office could sign in.
        var company = string.IsNullOrWhiteSpace(req.Company) ? null : req.Company.Trim();
        if (company is null && await conn.ExecuteScalarAsync<bool>(new CommandDefinition(
                "SELECT fn_auth_needs_company()", transaction: _uow.Transaction, cancellationToken: ct)))
            throw new DomainException("COMPANY_REQUIRED",
                "Enter your company's sign-in code as well. Your administrator has it.", 400);

        var rows = (await conn.QueryAsync<AuthRow>(new CommandDefinition(
            """
            SELECT staff_id AS StaffId, tenant_id AS TenantId, site_id AS SiteId,
                   full_name AS FullName, role::text AS Role,
                   password_hash AS PasswordHash, must_change AS MustChange,
                   failed_logins AS FailedLogins, locked_until AS LockedUntil,
                   is_active AS IsActive
              FROM fn_auth_lookup(@employeeNo, @company)
            """,
            new { employeeNo = req.EmployeeNo, company },
            transaction: _uow.Transaction, cancellationToken: ct))).ToList();
        // Never guess between two people: with a company given there is at
        // most one (unique per company); without, only on a one-company server.
        var row = rows.Count == 1 ? rows[0] : null;

        // One message for "no such employee" and "wrong password". Telling them
        // apart lets anyone enumerate who works at the station.
        var invalid = new DomainException("INVALID_CREDENTIALS",
            "That employee number or password is not right.", 401);

        if (row is null || !row.IsActive)
        {
            // The REPLY stays vague on purpose. The LOG does not: an account
            // that has never been given a password looks exactly like a typo
            // otherwise, and that is what a freshly seeded database is.
            var why = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
                "SELECT fn_auth_diagnose(@employeeNo, @company)",
                new { employeeNo = req.EmployeeNo, company },
                transaction: _uow.Transaction, cancellationToken: ct));
            _log.LogInformation("Login failed for {EmployeeNo}: {Why}", req.EmployeeNo, why);
            throw invalid;
        }

        if (row.LockedUntil is { } until && until > DateTime.UtcNow)
            throw new DomainException("ACCOUNT_LOCKED",
                $"Too many failed attempts. Try again after {DateTime.SpecifyKind(until, DateTimeKind.Utc).ToLocalTime():HH:mm}, "
                + "or ask a manager to reset it.", 423);

        bool ok;
        try
        {
            ok = BCrypt.Net.BCrypt.Verify(req.Password, row.PasswordHash);
        }
        catch (BCrypt.Net.SaltParseException)
        {
            // The stored hash is not a bcrypt hash at all. That is a setup
            // fault, not a wrong password, and it must not surface as a 500 --
            // an unhandled exception here tells an attacker the account exists
            // and tells the operator nothing useful.
            _log.LogError("Stored password hash for {EmployeeNo} is malformed. "
                        + "Reset it with: dotnet run -- --set-password {EmployeeNo} '<password>'",
                          req.EmployeeNo, req.EmployeeNo);
            throw new DomainException("CREDENTIAL_CORRUPT",
                "This account's password needs to be reset before you can sign in. "
                + "Ask an administrator.", 409);
        }

        if (!ok)
        {
            // Recorded through a SECURITY DEFINER function so the lockout
            // counter increments even though no tenant context is set yet.
            await conn.ExecuteAsync(new CommandDefinition(
                "SELECT fn_auth_record_attempt(@id, false)", new { id = row.StaffId },
                transaction: _uow.Transaction, cancellationToken: ct));
            throw invalid;
        }

        await conn.ExecuteAsync(new CommandDefinition(
            "SELECT fn_auth_record_attempt(@id, true)", new { id = row.StaffId },
            transaction: _uow.Transaction, cancellationToken: ct));

        // The tenant is known from here on, so the rest of this request runs
        // under the same isolation as every other request. Without this the
        // session insert below is refused by the staff_session policy -- which
        // is RLS working correctly, on a request that had simply never told it
        // who it was.
        await _uow.SetTenantContextAsync(row.TenantId, row.StaffId, ct);

        var hours = _cfg.GetValue("Auth:SessionHours", 12);
        var expires = DateTime.UtcNow.AddHours(hours);   // Kind = Utc

        var sessionId = await conn.ExecuteScalarAsync<Guid>(new CommandDefinition(
            """
            INSERT INTO staff_session (tenant_id, staff_id, expires_at, ip_address, user_agent)
            VALUES (@tenant, @staff, @expires, @ip::inet, @agent)
            RETURNING id
            """,
            new { tenant = row.TenantId, staff = row.StaffId, expires, ip, agent },
            transaction: _uow.Transaction, cancellationToken: ct));

        return new LoginResponse(
            IssueToken(row, sessionId, expires), expires, row.StaffId, row.FullName,
            row.Role, row.SiteId ?? Guid.Empty, row.MustChange,
            RolePermissions.For(row.Role).ToArray());
    }

    private string IssueToken(AuthRow row, Guid sessionId, DateTime expires)
    {
        var secret = _cfg["Auth:SigningKey"]
            ?? throw new InvalidOperationException(
                "Auth:SigningKey is not configured. Set it via environment or a secret "
                + "store — the API will not start with a built-in default, because a "
                + "default signing key in source is a signing key everyone has.");

        if (secret.Length < 32)
            throw new InvalidOperationException("Auth:SigningKey must be at least 32 characters.");

        var creds = new SigningCredentials(
            new SymmetricSecurityKey(Encoding.UTF8.GetBytes(secret)),
            SecurityAlgorithms.HmacSha256);

        var token = new JwtSecurityToken(
            issuer: _cfg["Auth:Issuer"] ?? "fcms",
            audience: _cfg["Auth:Audience"] ?? "fcms",
            claims: new[]
            {
                new Claim("staff_id",   row.StaffId.ToString()),
                new Claim("tenant_id",  row.TenantId.ToString()),
                new Claim("site_id",    (row.SiteId ?? Guid.Empty).ToString()),
                new Claim("session_id", sessionId.ToString()),
                new Claim("role",       row.Role),
                new Claim("name",       row.FullName),
            },
            expires: expires,
            signingCredentials: creds);

        return new JwtSecurityTokenHandler().WriteToken(token);
    }

    public async Task ChangePasswordAsync(ChangePasswordRequest req, CancellationToken ct)
    {
        if (req.NewPassword.Length < 10)
            throw new DomainException("WEAK_PASSWORD",
                "Use at least 10 characters.");

        var conn = await _uow.ConnectionAsync(ct);
        var hash = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
            "SELECT password_hash FROM staff_credential WHERE staff_id = @id",
            new { id = _user.StaffId },
            transaction: _uow.Transaction, cancellationToken: ct));

        if (hash is null || !BCrypt.Net.BCrypt.Verify(req.CurrentPassword, hash))
            // 422, not 401: the person IS signed in; only the old password was wrong.
            throw new DomainException("INVALID_CREDENTIALS", "Your current password is not right.", 422);

        await conn.ExecuteAsync(new CommandDefinition(
            """
            UPDATE staff_credential
               SET password_hash = @hash, must_change = false, password_set_at = now()
             WHERE staff_id = @id
            """,
            new { id = _user.StaffId, hash = BCrypt.Net.BCrypt.HashPassword(req.NewPassword, 12) },
            transaction: _uow.Transaction, cancellationToken: ct));

        // Every other session for this person dies. If the password was changed
        // because it leaked, leaving the old sessions alive defeats the change.
        await conn.ExecuteAsync(new CommandDefinition(
            """
            UPDATE staff_session
               SET revoked_at = now(), revoke_reason = 'Password changed'
             WHERE staff_id = @id AND id <> @session AND revoked_at IS NULL
            """,
            new { id = _user.StaffId, session = _user.SessionId },
            transaction: _uow.Transaction, cancellationToken: ct));
    }

    public async Task LogoutAsync(CancellationToken ct)
    {
        var conn = await _uow.ConnectionAsync(ct);
        await conn.ExecuteAsync(new CommandDefinition(
            "UPDATE staff_session SET revoked_at = now(), revoke_reason = 'Signed out' " +
            " WHERE id = @id AND revoked_at IS NULL",
            new { id = _user.SessionId },
            transaction: _uow.Transaction, cancellationToken: ct));
    }
}

public static class AuthEndpoints
{
    public static void MapAuth(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api/auth");

        g.MapPost("/login", async (LoginRequest req, AuthService svc, HttpContext ctx,
                                   CancellationToken ct) =>
        {
            var res = await svc.LoginAsync(req,
                ctx.Connection.RemoteIpAddress?.ToString(),
                ctx.Request.Headers.UserAgent.ToString(), ct);
            AuthCookie.Set(ctx, res.Token, res.ExpiresAt);
            // The web app keeps no token: its session is the HttpOnly cookie.
            // Other callers (scripts, integrations, tests) still get one.
            return Results.Ok(AuthCookie.IsWebApp(ctx) ? res with { Token = "" } : res);
        })
         .AllowAnonymous()          // the one way in without a token (fallback policy, A2)
         .RequireRateLimiting("login");

        // Whether the sign-in screen must ask for the company's code: true
        // only when the server holds more than one active company.
        g.MapGet("/sign-in-options", async (IUnitOfWork uow, CancellationToken ct) =>
        {
            var conn = await uow.ConnectionAsync(ct);
            var ask = await conn.ExecuteScalarAsync<bool>(new CommandDefinition(
                "SELECT fn_auth_needs_company()", transaction: uow.Transaction, cancellationToken: ct));
            return Results.Ok(new SignInOptions { AskCompany = ask });
        }).AllowAnonymous();

        g.MapPost("/change-password", async (ChangePasswordRequest req, AuthService svc,
                                             CancellationToken ct) =>
        {
            await svc.ChangePasswordAsync(req, ct);
            return Results.Ok(new { changed = true });
        }).RequireAuthorization()
          // Guessing the current password from an open session is guessing a
          // password: limited like sign-in.
          .RequireRateLimiting("login");

        g.MapPost("/logout", async (AuthService svc, HttpContext ctx, CancellationToken ct) =>
        {
            await svc.LogoutAsync(ct);
            AuthCookie.Clear(ctx);
            return Results.Ok(new { signedOut = true });
        }).RequireAuthorization();

        g.MapGet("/me", async (ICurrentUser u, IUnitOfWork uow, CancellationToken ct) =>
        {
            if (!u.IsAuthenticated) return Results.Unauthorized();
            // The company's currency and country: every screen formats money in
            // it. A company is created in one currency anywhere in East Africa;
            // the screens had Uganda shillings written into them.
            var conn = await uow.ConnectionAsync(ct);
            // And the site's clock: its timezone and the hour its business day
            // starts. The screens took the browser's clock and 06:00, so a
            // device on another timezone -- head office in Kampala looking at
            // Juba, a laptop left on UTC -- named the wrong business day for
            // hours a day (CI, 16 Dec 2026). Head office with no working site
            // gets the company's timezone.
            var co = await conn.QuerySingleOrDefaultAsync<(string Currency, string Country, string Timezone, string DayStartsAt, bool InGroup)>(new CommandDefinition(
                """
                SELECT t.base_currency, t.country_code,
                       COALESCE(si.timezone, t.default_tz, 'Africa/Kampala'),
                       COALESCE(to_char(si.day_starts_at, 'HH24:MI'), '06:00'),
                       t.group_id IS NOT NULL
                  FROM tenant t LEFT JOIN site si ON si.id = @s
                 WHERE t.id = @t
                """,
                new { t = u.TenantId, s = u.SiteId }, transaction: uow.Transaction, cancellationToken: ct));
            return Results.Ok(new
            {
                staffId = u.StaffId, name = u.FullName, role = u.Role,
                siteId = u.SiteId, permissions = RolePermissions.For(u.Role),
                currency = co.Currency ?? "UGX", countryCode = co.Country ?? "UG",
                siteTimezone = co.Timezone ?? "Africa/Kampala", dayStartsAt = co.DayStartsAt ?? "06:00",
                // (1090) Read with other companies: the Group view is offered.
                inGroup = co.InGroup
            });
        }).RequireAuthorization();
    }
}


/// <summary>
/// The web app's session cookie: HttpOnly (script cannot read it), SameSite
/// Strict (another site's page cannot make the browser send it on a link or a
/// form), Secure over HTTPS, and gone when the token expires.
/// </summary>
public static class AuthCookie
{
    public const string Name = "fcms_session";
    public const string ItemKey = "fcms.auth.cookie";
    /// <summary>The header only the FCMS web app sends; required on a cookie-signed change (CSRF).</summary>
    public const string ClientHeader = "X-FCMS-Client";
    public const string ClientValue = "web";

    public static bool IsWebApp(HttpContext ctx) => ctx.Request.Headers[ClientHeader] == ClientValue;

    public static void Set(HttpContext ctx, string token, DateTime expiresAt) =>
        ctx.Response.Cookies.Append(Name, token, Options(ctx, expiresAt));

    public static void Clear(HttpContext ctx) =>
        ctx.Response.Cookies.Append(Name, "", Options(ctx, DateTime.UnixEpoch));

    private static CookieOptions Options(HttpContext ctx, DateTime expiresAt) => new()
    {
        HttpOnly = true,
        SameSite = SameSiteMode.Strict,
        Secure = ctx.Request.IsHttps,
        Path = "/",
        Expires = DateTime.SpecifyKind(expiresAt, DateTimeKind.Utc),   // converts implicitly
        IsEssential = true,
    };
}
