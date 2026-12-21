using Dapper;
using Fcms.Api.Common;
using Fcms.Api.Infrastructure;
using Npgsql;

namespace Fcms.Api.Features.Credit;

// ---------------------------------------------------------------------------
// This is audit finding H1.
//
// v1 had the credit_sale table, and POST /api/credit/sales, and not one line of
// frontend that called it. The balance rule needs credit in the allocation, so
// every station that pumped on credit — which is essentially every commercial
// station in Uganda and Kenya — had an attendant short by exactly the credit
// value, every shift, with no way to declare it. The shift could never balance.
//
// The API and the screen are both built here.
// ---------------------------------------------------------------------------

/// <summary>Dapper target: a class with settable properties, so Dapper
/// assigns column by column instead of matching a whole constructor.
/// See docs/DAPPER.md for why that matters.</summary>
public sealed class CustomerView
{
    public Guid Id { get; set; }
    public string Code { get; set; } = "";
    public string Name { get; set; } = "";
    public string? ContactPhone { get; set; }
    public decimal CreditLimit { get; set; }
    public int PaymentTermsDays { get; set; }
    public decimal Balance { get; set; }
    public decimal Headroom { get; set; }
    public DateTime? OldestInvoice { get; set; }
    public bool IsActive { get; set; }
    /// <summary>The site that opened the account.</summary>
    public string SiteName { get; set; } = "";
}

/// <summary>One customer payment, with what it paid off and where it sits in the books.</summary>
public sealed class PaymentDetail
{
    public Guid Id { get; set; }
    public Guid CustomerId { get; set; }
    public string CustomerName { get; set; } = "";
    public decimal Amount { get; set; }
    public string Method { get; set; } = "";
    public string? Reference { get; set; }
    public string? EvidenceUrl { get; set; }
    public string ReceivedByName { get; set; } = "";
    public DateTime ReceivedAt { get; set; }
    /// <summary>The station's day it belongs to (fn_customer_business_date).</summary>
    public DateOnly BusinessDate { get; set; }
    /// <summary>The time on the clock of the customer's site (fn_site_clock).</summary>
    public string? Clock { get; set; }
    /// <summary>What the customer owed just before it, and just after (the statement's running balance).</summary>
    public decimal BalanceBefore { get; set; }
    public decimal BalanceAfter { get; set; }
    /// <summary>The sales it paid off, oldest first; filled from a second query.</summary>
    public IReadOnlyList<PaymentApplied> Applied => _applied;
    private IReadOnlyList<PaymentApplied> _applied = Array.Empty<PaymentApplied>();
    internal void SetApplied(IReadOnlyList<PaymentApplied> rows) => _applied = rows;
    /// <summary>Its journal lines; filled from a third query.</summary>
    public IReadOnlyList<PaymentJournalLine> Journal => _journal;
    private IReadOnlyList<PaymentJournalLine> _journal = Array.Empty<PaymentJournalLine>();
    internal void SetJournal(IReadOnlyList<PaymentJournalLine> rows) => _journal = rows;
    /// <summary>The bank statement line it was matched to; null when it is not matched.</summary>
    public PaymentBankLine? Bank => _bank;
    private PaymentBankLine? _bank;
    internal void SetBank(PaymentBankLine? line) => _bank = line;
}

public sealed class PaymentApplied
{
    public Guid ChargeId { get; set; }
    /// <summary>FORECOURT or DEPOT.</summary>
    public string Source { get; set; } = "";
    public DateOnly BusinessDate { get; set; }
    public string? Reference { get; set; }
    public decimal ChargeAmount { get; set; }
    /// <summary>How much of this payment went to the charge.</summary>
    public decimal AppliedAmount { get; set; }
    /// <summary>The charge's own screen: its shift, or the depot load.</summary>
    public string? Link { get; set; }
}

public sealed class PaymentJournalLine
{
    public string AccountCode { get; set; } = "";
    public string AccountName { get; set; } = "";
    public decimal Amount { get; set; }
    public DateOnly PostingDate { get; set; }
}

public sealed class PaymentBankLine
{
    public DateOnly TxnDate { get; set; }
    public string Description { get; set; } = "";
    public string Reference { get; set; } = "";
    public decimal Amount { get; set; }
    public string AccountName { get; set; } = "";
}

/// <summary>Dapper target: class with settable properties. See docs/DAPPER.md.</summary>
public sealed class CustomerLedgerRow
{
    public string Id { get; set; } = "";
    public Guid CustomerId { get; set; }
    public DateTime At { get; set; }
    /// <summary>The station's day it belongs to: a sale at 02:00 is the night before's.</summary>
    public DateOnly BusinessDate { get; set; }
    public string Description { get; set; } = "";
    public decimal Litres { get; set; }
    public decimal Amount { get; set; }
    /// <summary>purchase | payment</summary>
    public string Kind { get; set; } = "";
    public string Shift { get; set; } = "";
}

public record UpsertCustomer(string Code, string Name, string? ContactPhone,
    decimal CreditLimit, int PaymentTermsDays);


public record RecordCreditSale(Guid CustomerId, Guid? VehicleId, Guid AttendantId,
    Guid NozzleId, decimal Litres, string? VoucherNo, int? Odometer,
    string? SignedBy, string? EvidenceUrl);

/// <summary>Dapper target: a class with settable properties, so Dapper
/// assigns column by column instead of matching a whole constructor.
/// See docs/DAPPER.md for why that matters.</summary>
public sealed class CreditSaleView
{
    public Guid Id { get; set; }
    public string CustomerName { get; set; } = "";
    public string? PlateNo { get; set; }
    public string AttendantName { get; set; } = "";
    public string ProductCode { get; set; } = "";
    public decimal Litres { get; set; }
    public decimal UnitPrice { get; set; }
    public decimal Amount { get; set; }
    public string? VoucherNo { get; set; }
    public DateTime RecordedAt { get; set; }
}

public record RecordPayment(Guid CustomerId, decimal Amount, string Method,
    string? Reference, string? EvidenceUrl);


/// <summary>Everything needed to price and validate one credit sale.</summary>
/// <remarks>Dapper target: a class with settable properties, so Dapper
/// assigns column by column instead of matching a whole constructor.
/// See docs/DAPPER.md for why that matters.</remarks>
internal sealed class CreditSaleContext
{
    public Guid ProductId { get; set; }
    /// <summary>What the customer pays: their agreed price, else the pump's.</summary>
    public decimal UnitPrice { get; set; }
    /// <summary>The agreement in force for this customer and grade (600), if any.</summary>
    public Guid? CustomerPriceId { get; set; }
    public Guid SiteId { get; set; }
    public string CustomerName { get; set; } = "";
    public decimal Headroom { get; set; }
    public decimal Balance { get; set; }
}


/// <summary>Dapper target: class with settable properties. See docs/DAPPER.md.</summary>
public sealed class AgeingRow
{
    /// <summary>Paid beyond everything billed: money the customer has on account (450).</summary>
    public decimal UnappliedCredit { get; set; }
    public Guid CustomerId { get; set; }
    public string Code { get; set; } = "";
    public string Name { get; set; } = "";
    public decimal CreditLimit { get; set; }
    public int PaymentTermsDays { get; set; }
    public decimal Balance { get; set; }
    public decimal Current30 { get; set; }
    public decimal Days31To60 { get; set; }
    public decimal Days61To90 { get; set; }
    public decimal Over90 { get; set; }
    public int? OldestDays { get; set; }
    public decimal PastTerms { get; set; }
    public decimal Headroom { get; set; }
    public bool IsActive { get; set; }
}

/// <summary>Dapper target: class with settable properties. See docs/DAPPER.md.</summary>
public sealed class StatementLineRow
{
    public DateTime At { get; set; }
    public string Kind { get; set; } = "";
    public string Reference { get; set; } = "";
    public string? Vehicle { get; set; }
    public decimal? Litres { get; set; }
    public decimal Debit { get; set; }
    public decimal Credit { get; set; }
    public decimal RunningBalance { get; set; }
    /// <summary>The screen of the record behind the line (a purchase opens its shift); null when it has none.</summary>
    public string? Link { get; set; }
    /// <summary>The station's day the line belongs to (fn_business_date): what the statement is dated and filtered by.</summary>
    public DateOnly BusinessDate { get; set; }
    /// <summary>The time of day on the clock of the site where it happened (920).</summary>
    public string? Clock { get; set; }
    /// <summary>The sale, load or payment behind the line (930).</summary>
    public Guid RecordId { get; set; }
}

public sealed class CreditService
{
    private readonly IUnitOfWork _uow;
    private readonly ICurrentUser _user;

    private static readonly HashSet<string> CompanyWide =
        new(StringComparer.OrdinalIgnoreCase) { "HEAD_OFFICE", "AUDITOR", "SYSTEM_ADMIN" };

    public CreditService(IUnitOfWork uow, ICurrentUser user) => (_uow, _user) = (uow, user);

    private static readonly HashSet<string> Methods =
        new(StringComparer.OrdinalIgnoreCase) { "CASH", "BANK", "MOBILE_MONEY", "CHEQUE", "CONTRA" };

    /// <summary>
    /// One customer's account, as a running list.
    ///
    /// Sales and payments in one sequence, because that is how a customer
    /// argues about a balance -- "I paid you on the 14th" only means something
    /// next to what was drawn on the 12th and the 15th. Two separate lists
    /// force whoever is on the phone to interleave them by eye.
    ///
    /// A payment is shown NEGATIVE. It reduces what is owed, and a statement
    /// where both columns are positive is one somebody has to read twice to
    /// know which way the money went.
    /// </summary>
    public async Task<IReadOnlyList<CustomerLedgerRow>> LedgerAsync(Guid customerId,
        CancellationToken ct)
    {
        Require("credit_customer.manage");
        var conn = await _uow.ConnectionAsync(ct);
        await StationScope.RequireCustomerAsync(conn, _uow, customerId, ct);

        return (await conn.QueryAsync<CustomerLedgerRow>(new CommandDefinition(
            """
            SELECT 'S' || cs.id::text     AS Id,
                   cs.customer_id         AS CustomerId,
                   cs.recorded_at         AS At,
                   fn_business_date(cs.site_id, cs.recorded_at) AS BusinessDate,
                   COALESCE('Voucher ' || cs.voucher_no, 'Fuel drawn') AS Description,
                   cs.litres              AS Litres,
                   cs.amount              AS Amount,
                   'purchase'             AS Kind,
                   COALESCE(sh.label::text, '') AS Shift
              FROM credit_sale cs
              LEFT JOIN shift sh ON sh.id = cs.shift_id
             WHERE cs.customer_id = @customerId

            UNION ALL

            SELECT 'P' || cp.id::text     AS Id,
                   cp.customer_id         AS CustomerId,
                   cp.received_at         AS At,
                   fn_customer_business_date(cp.customer_id, cp.received_at) AS BusinessDate,
                   COALESCE(cp.method::text || ' ' || cp.reference,
                            cp.method::text) AS Description,
                   0                      AS Litres,
                   -cp.amount             AS Amount,
                   'payment'              AS Kind,
                   ''                     AS Shift
              FROM credit_payment cp
             WHERE cp.customer_id = @customerId

            UNION ALL

            -- (1010) The balance brought in at go-live: positive is owed,
            -- negative was paid ahead.
            SELECT 'O' || ob.id::text     AS Id,
                   ob.customer_id         AS CustomerId,
                   ob.effective_at        AS At,
                   ob.as_of               AS BusinessDate,
                   'Brought forward: ' || ob.reference AS Description,
                   0                      AS Litres,
                   ob.amount              AS Amount,
                   'opening'              AS Kind,
                   ''                     AS Shift
              FROM opening_balance ob
             WHERE ob.customer_id = @customerId AND ob.kind = 'CUSTOMER' AND ob.voided_at IS NULL

             ORDER BY 4 DESC, 3 DESC
             LIMIT 200
            """,
            new { customerId },
            transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }

    public async Task<IReadOnlyList<CustomerView>> CustomersAsync(bool activeOnly,
                                                                  CancellationToken ct)
    {
        var conn = await _uow.ConnectionAsync(ct);
        return (await conn.QueryAsync<CustomerView>(new CommandDefinition(
            """
            SELECT c.id, c.code, c.name, c.contact_phone AS ContactPhone,
                   c.credit_limit AS CreditLimit, c.payment_terms_days AS PaymentTermsDays,
                   COALESCE(a.balance, 0)  AS Balance,
                   COALESCE(a.headroom, c.credit_limit) AS Headroom,
                   a.oldest_invoice AS OldestInvoice, c.is_active AS IsActive,
                   COALESCE((SELECT name FROM site WHERE id = c.site_id), '') AS SiteName
              FROM credit_customer c
              LEFT JOIN v_credit_ageing a ON a.customer_id = c.id
             WHERE (@activeOnly = false OR c.is_active)
               -- A station sees its own customers; head office sees all (1150).
               AND fn_station_scope_ok(c.site_id)
             ORDER BY c.name
            """,
            new { activeOnly }, transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }

    public async Task<Guid> UpsertCustomerAsync(Guid? id, UpsertCustomer req, CancellationToken ct)
    {
        Require("credit_customer.manage");
        var conn = await _uow.ConnectionAsync(ct);
        try
        {
            if (id is null)
                return await conn.ExecuteScalarAsync<Guid>(new CommandDefinition(
                    """
                    INSERT INTO credit_customer
                      (tenant_id, site_id, code, name, contact_phone, credit_limit, payment_terms_days)
                    VALUES (@tenant, @site, @code, @name, @phone, @limit, @terms)
                    RETURNING id
                    """,
                    new
                    {
                        tenant = _user.TenantId, site = _user.SiteId, req.Code, req.Name,
                        phone = req.ContactPhone, limit = req.CreditLimit, terms = req.PaymentTermsDays
                    },
                    transaction: _uow.Transaction, cancellationToken: ct));

            await StationScope.RequireCustomerAsync(conn, _uow, id.Value, ct);
            var changed = await conn.ExecuteAsync(new CommandDefinition(
                """
                UPDATE credit_customer
                   SET code = @code, name = @name, contact_phone = @phone,
                       credit_limit = @limit, payment_terms_days = @terms
                 WHERE id = @id
                """,
                new
                {
                    id, req.Code, req.Name, phone = req.ContactPhone,
                    limit = req.CreditLimit, terms = req.PaymentTermsDays
                },
                transaction: _uow.Transaction, cancellationToken: ct));
            // It answered with the id for any id at all (audit 16 Dec 2026, item 11).
            if (changed == 0)
                throw new DomainException("NOT_FOUND", "No such customer.", 404);
            return id.Value;
        }
        catch (PostgresException ex) { throw PostgresErrors.Translate(ex); }
    }

    /// <summary>
    /// Record fuel billed to an account.
    ///
    /// The price comes from shift_price — the figure stamped on the shift when
    /// it opened — not from a live lookup and not from the client. A client that
    /// can name its own price is a client that can under-bill a customer and
    /// leave the attendant carrying the difference.
    ///
    /// The credit limit is checked but NOT enforced as a hard stop. The fuel is
    /// already in the customer's tank by the time a supervisor types this in;
    /// refusing the record would not un-pump it, it would only push the sale
    /// off the books, which is the exact outcome the limit exists to prevent.
    /// Over-limit raises a flag for a manager instead.
    /// </summary>
    public async Task<Guid> RecordSaleAsync(Guid shiftId, RecordCreditSale req,
                                            CancellationToken ct)
    {
        Require("credit_sale.record");

        if (req.Litres <= 0)
            throw new DomainException("INVALID_LITRES", "Litres must be more than zero.");

        var conn = await _uow.ConnectionAsync(ct);
        try
        {
            var ctx = await conn.QuerySingleOrDefaultAsync<CreditSaleContext>(
                new CommandDefinition(
                    """
                    SELECT t.product_id      AS ProductId,
                           -- (600) An agreed price in force beats the pump's.
                           -- The database checks it is this one, and stores
                           -- the pump price beside it for the cash-up.
                           COALESCE(cp.price, fn_shift_price(@shift, t.product_id)) AS UnitPrice,
                           cp.customer_price_id AS CustomerPriceId,
                           s.site_id         AS SiteId,
                           h.name            AS CustomerName,
                           h.headroom        AS Headroom,
                           h.balance         AS Balance
                      FROM shift s
                      JOIN nozzle n ON n.id = @nozzle
                      JOIN tank t   ON t.id = n.tank_id
                      -- Under a row lock on the customer. Reading the balance
                      -- from the view instead let two attendants selling to the
                      -- same haulier at the same moment BOTH see the headroom
                      -- before either sale existed -- so neither flagged, and
                      -- the customer went over their limit with nobody told.
                      -- A haulier with two trucks on the forecourt is an
                      -- ordinary Tuesday, not a rare interleaving.
                      CROSS JOIN fn_customer_headroom(@customer) h
                      LEFT JOIN LATERAL fn_customer_price(@customer, t.product_id,
                                                          fn_shift_price(@shift, t.product_id), now()) cp ON TRUE
                     WHERE s.id = @shift
                    """,
                    new { shift = shiftId, nozzle = req.NozzleId, customer = req.CustomerId },
                    transaction: _uow.Transaction, cancellationToken: ct));

            if (ctx is null)
                throw new DomainException("UNKNOWN_CONTEXT",
                    "That shift, nozzle or customer could not be found.", 404);

            var amount = Math.Round(req.Litres * ctx.UnitPrice, 2);

            var id = await conn.ExecuteScalarAsync<Guid>(new CommandDefinition(
                """
                INSERT INTO credit_sale
                  (tenant_id, site_id, shift_id, customer_id, vehicle_id, staff_id,
                   attendant_id,
                   nozzle_id, product_id, litres, unit_price, amount, voucher_no,
                   odometer, signed_by, evidence_url, customer_price_id)
                VALUES (@tenant, @site, @shift, @customer, @vehicle, @staff,
                        @attendant,
                        @nozzle, @product, @litres, @price, @amount, @voucher,
                        @odometer, @signedBy, @evidence, @agreement)
                RETURNING id
                """,
                new
                {
                    tenant = _user.TenantId, site = ctx.SiteId, shift = shiftId,
                    customer = req.CustomerId, vehicle = req.VehicleId,
                    // staff_id is the SUPERVISOR who recorded it. The composite FK
                    // on credit_sale.staff_id requires an operator, and an
                    // attendant is not one — they cannot author this.
                    staff = _user.StaffId,
                    // The attendant whose nozzle pumped it -- the person the
                    // credit settles against at close (520). It was asked for
                    // and dropped; the database checks they held that nozzle.
                    attendant = req.AttendantId == Guid.Empty ? (Guid?)null : req.AttendantId,
                    nozzle = req.NozzleId, product = ctx.ProductId,
                    litres = req.Litres, price = ctx.UnitPrice, amount,
                    voucher = req.VoucherNo, odometer = req.Odometer,
                    signedBy = req.SignedBy, evidence = req.EvidenceUrl,
                    agreement = ctx.CustomerPriceId
                },
                transaction: _uow.Transaction, cancellationToken: ct));

            if (amount > ctx.Headroom)
                await conn.ExecuteAsync(new CommandDefinition(
                    """
                    SELECT fn_raise_flag(@tenant, @site, @shift, 'credit_sale', @id::text,
                                         'CREDIT_LIMIT_EXCEEDED', 'WARN',
                                         jsonb_build_object('customer', @name,
                                           'balance', @balance, 'headroom', @headroom,
                                           'this_sale', @amount))
                    """,
                    new
                    {
                        tenant = _user.TenantId, site = ctx.SiteId, shift = shiftId,
                        id, name = ctx.CustomerName, balance = ctx.Balance,
                        headroom = ctx.Headroom, amount
                    },
                    transaction: _uow.Transaction, cancellationToken: ct));

            return id;
        }
        catch (PostgresException ex) { throw PostgresErrors.Translate(ex); }
    }

    public async Task<IReadOnlyList<CreditSaleView>> ForShiftAsync(Guid shiftId,
                                                                   CancellationToken ct)
    {
        var conn = await _uow.ConnectionAsync(ct);
        await StationScope.RequireShiftAsync(conn, _uow, shiftId, ct);
        return (await conn.QueryAsync<CreditSaleView>(new CommandDefinition(
            """
            SELECT cs.id, cc.name AS CustomerName, cv.plate_no AS PlateNo,
                   st.full_name AS AttendantName, p.code AS ProductCode,
                   cs.litres, cs.unit_price AS UnitPrice, cs.amount,
                   cs.voucher_no AS VoucherNo, cs.recorded_at AS RecordedAt
              FROM credit_sale cs
              JOIN credit_customer cc ON cc.id = cs.customer_id
              -- The attendant it is set against, not the supervisor who typed it.
              JOIN staff st ON st.id = COALESCE(cs.attendant_id, cs.staff_id)
              JOIN product p ON p.id = cs.product_id
              LEFT JOIN credit_vehicle cv ON cv.id = cs.vehicle_id
             WHERE cs.shift_id = @shift
             ORDER BY cs.recorded_at
            """,
            new { shift = shiftId }, transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }

    public async Task<Guid> RecordPaymentAsync(RecordPayment req, CancellationToken ct)
    {
        Require("credit_payment.record");

        if (req.Amount <= 0)
            throw new DomainException("INVALID_AMOUNT", "A payment must be more than zero.");
        if (!Methods.Contains(req.Method))
            throw new DomainException("INVALID_METHOD",
                $"'{req.Method}' is not a payment method. Use one of: {string.Join(", ", Methods)}");

        var conn = await _uow.ConnectionAsync(ct);
        try
        {
            return await conn.ExecuteScalarAsync<Guid>(new CommandDefinition(
                """
                INSERT INTO credit_payment
                  (tenant_id, customer_id, amount, method, reference, evidence_url, received_by)
                VALUES (@tenant, @customer, @amount, @method, @reference, @evidence, @actor)
                RETURNING id
                """,
                new
                {
                    tenant = _user.TenantId, customer = req.CustomerId, amount = req.Amount,
                    method = req.Method.ToUpperInvariant(), reference = req.Reference,
                    evidence = req.EvidenceUrl, actor = _user.StaffId
                },
                transaction: _uow.Transaction, cancellationToken: ct));
        }
        catch (PostgresException ex) { throw PostgresErrors.Translate(ex); }
    }



    /// <summary>
    /// Ageing, FIFO.
    ///
    /// A balance on its own is the least useful thing you can know about a
    /// receivable: 4 million owed since last week and 4 million owed since
    /// March are the same number and completely different problems.
    ///
    /// `PastTerms` respects each customer's own agreed days rather than a
    /// single house rule -- a 30-day customer at 45 days is late, a 60-day
    /// customer at 45 days is not, and treating them alike loses you one of
    /// them.
    /// </summary>
    public async Task<IReadOnlyList<AgeingRow>> AgeingAsync(CancellationToken ct)
    {
        // A financial report: it had no permission check of its own, so any signed-in
        // user in the company could read it.
        if (!_user.Can("report.view"))
            throw new DomainException("FORBIDDEN", "This needs report.view.", 403);

        var conn = await _uow.ConnectionAsync(ct);
        return (await conn.QueryAsync<AgeingRow>(new CommandDefinition(
            """
            SELECT b.customer_id AS CustomerId, b.code AS Code, b.name AS Name,
                   b.credit_limit AS CreditLimit,
                   b.payment_terms_days AS PaymentTermsDays,
                   b.balance AS Balance, b.current_30 AS Current30,
                   b.days_31_60 AS Days31To60, b.days_61_90 AS Days61To90,
                   b.over_90 AS Over90, b.oldest_days AS OldestDays,
                   b.past_terms AS PastTerms, b.headroom AS Headroom,
                   b.unapplied_credit AS UnappliedCredit,
                   b.is_active AS IsActive
              FROM v_credit_ageing_buckets b
              -- Each site its own debtors; a station accountant saw the depot's.
              JOIN credit_customer c ON c.id = b.customer_id
             WHERE (b.is_active OR b.balance <> 0)
               AND (@site::uuid IS NULL OR c.site_id = @site)
             ORDER BY b.past_terms DESC, b.balance DESC, b.name
            """,
            new { site = CompanyWide.Contains(_user.Role) ? (Guid?)null : _user.SiteId },
            transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }

    /// <summary>
    /// One payment: who paid what, how and when; the sales it paid off, oldest
    /// first, as the account settles them (v_credit_sale_settlement pools every
    /// receipt against the charges in order; a payment takes its place in that
    /// queue by when it was received); its journal; and its bank line.
    /// </summary>
    public async Task<PaymentDetail> PaymentAsync(Guid paymentId, CancellationToken ct)
    {
        if (!_user.Can("report.view") && !_user.Can("credit_customer.manage"))
            throw new DomainException("FORBIDDEN", "This needs report.view or credit_customer.manage.", 403);

        var conn = await _uow.ConnectionAsync(ct);
        var head = await conn.QuerySingleOrDefaultAsync<PaymentDetail>(new CommandDefinition(
            """
            SELECT cp.id AS Id, cp.customer_id AS CustomerId, c.name AS CustomerName,
                   cp.amount AS Amount, cp.method AS Method, cp.reference AS Reference,
                   cp.evidence_url AS EvidenceUrl, st.full_name AS ReceivedByName,
                   cp.received_at AS ReceivedAt,
                   fn_customer_business_date(cp.customer_id, cp.received_at) AS BusinessDate,
                   fn_site_clock(fn_customer_site(cp.customer_id), cp.received_at) AS Clock,
                   v.running_balance + cp.amount AS BalanceBefore,
                   v.running_balance AS BalanceAfter
              FROM credit_payment cp
              JOIN credit_customer c ON c.id = cp.customer_id
              JOIN staff st ON st.id = cp.received_by
              JOIN v_credit_statement v ON v.record_id = cp.id
             WHERE cp.id = @id AND fn_station_scope_ok(c.site_id)
            """,
            new { id = paymentId }, transaction: _uow.Transaction, cancellationToken: ct));
        if (head is null)
            throw new DomainException("PAYMENT_NOT_FOUND", "There is no such payment, or it is not one this account can see.", 404);

        head.SetApplied((await conn.QueryAsync<PaymentApplied>(new CommandDefinition(
            """
            WITH charges AS (
              SELECT s.credit_sale_id AS id, s.source, s.voucher_no, s.amount, s.site_id, s.recorded_at,
                     SUM(s.amount) OVER (ORDER BY s.recorded_at, s.credit_sale_id) AS billed_through
                FROM v_credit_sale_settlement s WHERE s.customer_id = @customer
            ), receipts AS (
              -- (1010) every receipt, an opening paid ahead included, in the
              -- order the account settles them (v_credit_sale_settlement)
              SELECT p.id, p.amount,
                     SUM(p.amount) OVER (ORDER BY p.at, p.id) AS paid_through
                FROM v_customer_receipt p WHERE p.customer_id = @customer
            ), mine AS (
              SELECT paid_through - amount AS lo, paid_through AS hi FROM receipts WHERE id = @id
            )
            SELECT c.id AS ChargeId, c.source AS Source,
                   fn_business_date(c.site_id, c.recorded_at) AS BusinessDate,
                   c.voucher_no AS Reference, c.amount AS ChargeAmount,
                   LEAST(m.hi, c.billed_through) - GREATEST(m.lo, c.billed_through - c.amount) AS AppliedAmount,
                   CASE c.source
                     WHEN 'DEPOT' THEN '/depot?load=' || c.id || '&from=' || fn_business_date(c.site_id, c.recorded_at)
                     WHEN 'OPENING' THEN '/opening-balances?customer=' || @customer
                     ELSE (SELECT '/shift-closure/reports?shift=' || cs.shift_id FROM credit_sale cs WHERE cs.id = c.id)
                   END AS Link
              FROM charges c CROSS JOIN mine m
             WHERE LEAST(m.hi, c.billed_through) > GREATEST(m.lo, c.billed_through - c.amount)
             ORDER BY c.recorded_at, c.id
            """,
            new { id = paymentId, customer = head.CustomerId },
            transaction: _uow.Transaction, cancellationToken: ct))).ToList());

        head.SetJournal((await conn.QueryAsync<PaymentJournalLine>(new CommandDefinition(
            """
            SELECT a.code AS AccountCode, a.name AS AccountName, l.amount AS Amount,
                   j.posting_date AS PostingDate
              FROM gl_journal j
              JOIN gl_line l    ON l.journal_id = j.id
              JOIN gl_account a ON a.id = l.account_id
             WHERE j.source = 'credit_payment' AND j.source_id = @id::text
             ORDER BY l.amount DESC, a.code
            """,
            new { id = paymentId }, transaction: _uow.Transaction, cancellationToken: ct))).ToList());

        head.SetBank(await conn.QueryFirstOrDefaultAsync<PaymentBankLine>(new CommandDefinition(
            """
            SELECT bl.txn_date AS TxnDate, bl.description AS Description, bl.reference AS Reference,
                   bl.amount AS Amount, ma.name AS AccountName
              FROM gl_journal j
              JOIN gl_line l               ON l.journal_id = j.id
              JOIN bank_match_book mb      ON mb.gl_line_id = l.id
              JOIN bank_match m            ON m.id = mb.match_id AND m.undone_at IS NULL
              JOIN bank_match_statement ms ON ms.match_id = m.id
              JOIN bank_statement_line bl  ON bl.id = ms.line_id
              JOIN money_account ma        ON ma.id = bl.money_account_id
             WHERE j.source = 'credit_payment' AND j.source_id = @id::text
             ORDER BY bl.txn_date
             LIMIT 1
            """,
            new { id = paymentId }, transaction: _uow.Transaction, cancellationToken: ct)));

        return head;
    }

    /// <summary>
    /// A full statement with a running balance -- the document that goes to a
    /// transporter who disputes their bill. Every line carries the voucher or
    /// payment reference that backs it, because a statement somebody cannot
    /// check against their own paperwork settles nothing.
    /// </summary>
    public async Task<IReadOnlyList<StatementLineRow>> FullStatementAsync(Guid customerId,
        DateOnly? from, DateOnly? to, CancellationToken ct)
    {
        // A financial report: it had no permission check of its own, so any signed-in
        // user in the company could read it.
        if (!_user.Can("report.view"))
            throw new DomainException("FORBIDDEN", "This needs report.view.", 403);

        var conn = await _uow.ConnectionAsync(ct);
        await StationScope.RequireCustomerAsync(conn, _uow, customerId, ct);
        return (await conn.QueryAsync<StatementLineRow>(new CommandDefinition(
            """
            SELECT at AS At, kind AS Kind, reference AS Reference,
                   vehicle AS Vehicle, litres AS Litres,
                   debit AS Debit, credit AS Credit,
                   running_balance AS RunningBalance, link AS Link,
                   business_date AS BusinessDate, site_clock AS Clock,
                   record_id AS RecordId
              FROM v_credit_statement
             WHERE customer_id = @customer
               -- The station's day, as the shifts count it: a sale at 02:00 is
               -- the night before's (900).
               AND (@from::date IS NULL OR business_date >= @from::date)
               AND (@to::date   IS NULL OR business_date <= @to::date)
             ORDER BY business_date, at, kind
            """,
            new { customer = customerId, from, to },
            transaction: _uow.Transaction, cancellationToken: ct))).ToList();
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

public static class CreditEndpoints
{
    public static void MapCredit(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api/credit").RequireAuthorization();

        g.MapGet("/customers", async (bool? activeOnly, CreditService s, CancellationToken ct) =>
            Results.Ok(await s.CustomersAsync(activeOnly ?? true, ct)));

        g.MapGet("/customers/{id:guid}/ledger",
            async (Guid id, CreditService s, CancellationToken ct) =>
                Results.Ok(await s.LedgerAsync(id, ct)));

        g.MapPost("/customers", async (UpsertCustomer req, CreditService s, CancellationToken ct) =>
            Results.Ok(new { customerId = await s.UpsertCustomerAsync(null, req, ct) }));

        g.MapPut("/customers/{id:guid}",
            async (Guid id, UpsertCustomer req, CreditService s, CancellationToken ct) =>
                Results.Ok(new { customerId = await s.UpsertCustomerAsync(id, req, ct) }));

        // The endpoint v1 never called from anywhere.
        g.MapPost("/shifts/{shiftId:guid}/sales",
            async (Guid shiftId, RecordCreditSale req, CreditService s, CancellationToken ct) =>
                Results.Ok(new { creditSaleId = await s.RecordSaleAsync(shiftId, req, ct) }));

        g.MapGet("/shifts/{shiftId:guid}/sales",
            async (Guid shiftId, CreditService s, CancellationToken ct) =>
                Results.Ok(await s.ForShiftAsync(shiftId, ct)));

        g.MapPost("/payments", async (RecordPayment req, CreditService s, CancellationToken ct) =>
            Results.Ok(new { paymentId = await s.RecordPaymentAsync(req, ct) }));

        g.MapGet("/ageing", async (CreditService s, CancellationToken ct) =>
            Results.Ok(await s.AgeingAsync(ct)));

        g.MapGet("/payments/{id:guid}", async (Guid id, CreditService s, CancellationToken ct) =>
            Results.Ok(await s.PaymentAsync(id, ct)));
        g.MapGet("/customers/{id:guid}/full-statement",
            async (Guid id, DateOnly? from, DateOnly? to, CreditService s,
                   CancellationToken ct) =>
                Results.Ok(await s.FullStatementAsync(id, from, to, ct)));

    }
}
