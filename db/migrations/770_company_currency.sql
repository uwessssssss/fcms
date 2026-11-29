-- 770: FCMS keeps a company's books in the company's own currency.
--
-- A company is created in Uganda, Kenya, Tanzania, Rwanda, Burundi, South
-- Sudan or DR Congo, and keeps one set of books, so one currency, at every
-- site. The tenant already held base_currency; three things still assumed
-- Uganda:
--   * no check on base_currency: any three letters went in;
--   * the books' controls (fn_gl_controls, fn_gl_controls_checked) labelled
--     every figure 'UGX' whatever the company's currency;
--   * the platform's company list did not say a company's clock, so new sites
--     were all created on Kampala time -- an hour off in Rwanda, Burundi and
--     South Sudan, where a night shift's takings then fell on the wrong day.

-- The countries' own currencies, and US dollars (fuel in South Sudan and the
-- DRC is often priced in dollars).
ALTER TABLE tenant DROP CONSTRAINT IF EXISTS tenant_base_currency_check;
ALTER TABLE tenant ADD CONSTRAINT tenant_base_currency_check
  CHECK (base_currency IN ('UGX', 'KES', 'TZS', 'RWF', 'BIF', 'SSP', 'CDF', 'USD'));

-- The currency of the company this session works for.
CREATE OR REPLACE FUNCTION fn_tenant_currency() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT base_currency::text FROM tenant
                    WHERE id = NULLIF(current_setting('app.tenant_id', true), '')::uuid), 'UGX')
$$;

CREATE OR REPLACE FUNCTION fn_gl_controls(p_as_of date)
RETURNS TABLE (control text, detail text, ledger numeric, record numeric, difference numeric, unit text)
LANGUAGE sql STABLE AS $$
  WITH cut AS (SELECT ((p_as_of + 1)::timestamp AT TIME ZONE 'Africa/Kampala') AS t),
  gl AS (
    SELECT a.code, l.*, j.posting_date FROM gl_line l
      JOIN gl_journal j ON j.id = l.journal_id JOIN gl_account a ON a.id = l.account_id
     WHERE j.posting_date <= p_as_of)
  -- 1. The books balance.
  SELECT 'Trial balance', 'debits less credits', COALESCE((SELECT SUM(amount) FROM gl), 0), 0::numeric,
         COALESCE((SELECT SUM(amount) FROM gl), 0), fn_tenant_currency()
  UNION ALL
  -- 2. Receivables: the control account against the customers' accounts.
  SELECT 'Receivables (1100)', 'against every customer''s account',
         (SELECT COALESCE(SUM(ledger), 0) FROM fn_ar_reconciliation(p_as_of)),
         (SELECT COALESCE(SUM(subledger), 0) FROM fn_ar_reconciliation(p_as_of)),
         (SELECT COALESCE(SUM(difference), 0) FROM fn_ar_reconciliation(p_as_of)), fn_tenant_currency()
  UNION ALL
  -- 3. Staff shortages: the control account against what is still owed.
  SELECT 'Staff shortages (1110)', 'against shortages less recoveries',
         COALESCE((SELECT SUM(amount) FROM gl WHERE code = '1110'), 0),
         COALESCE((SELECT SUM(ss.amount) FROM staff_shortage ss, cut WHERE ss.created_at < cut.t), 0)
       - COALESCE((SELECT SUM(sr.amount) FROM shortage_recovery sr, cut WHERE sr.recovered_at < cut.t), 0),
         COALESCE((SELECT SUM(amount) FROM gl WHERE code = '1110'), 0)
       - (COALESCE((SELECT SUM(ss.amount) FROM staff_shortage ss, cut WHERE ss.created_at < cut.t), 0)
        - COALESCE((SELECT SUM(sr.amount) FROM shortage_recovery sr, cut WHERE sr.recovered_at < cut.t), 0)), fn_tenant_currency()
  UNION ALL
  -- 4. Fuel stock: the ledger's litres in each tank against its last dip.
  SELECT 'Fuel stock (1200)', t.code || ' litres against the last dip',
         COALESCE((SELECT SUM(qty) FROM gl WHERE code = '1200' AND tank_id = t.id), 0),
         d.product_litres,
         COALESCE((SELECT SUM(qty) FROM gl WHERE code = '1200' AND tank_id = t.id), 0) - d.product_litres, 'L'
    FROM tank t
    CROSS JOIN LATERAL (SELECT dr.product_litres FROM dip_reading dr, cut
                         WHERE dr.tank_id = t.id AND dr.context = 'SHIFT_CLOSE' AND dr.captured_at < cut.t
                         ORDER BY dr.captured_at DESC LIMIT 1) d
  UNION ALL
  -- 5. Shop stock: items in the ledger against items on hand.
  SELECT 'Shop stock (1210)', s.code || ': items against stock on hand',
         COALESCE((SELECT SUM(qty) FROM gl WHERE code = '1210' AND site_id = s.id), 0),
         COALESCE((SELECT SUM(dm.signed_qty) FROM dry_movement dm, cut WHERE dm.site_id = s.id AND dm.occurred_at < cut.t), 0),
         COALESCE((SELECT SUM(qty) FROM gl WHERE code = '1210' AND site_id = s.id), 0)
       - COALESCE((SELECT SUM(dm.signed_qty) FROM dry_movement dm, cut WHERE dm.site_id = s.id AND dm.occurred_at < cut.t), 0),
         'items'
    FROM site s WHERE EXISTS (SELECT 1 FROM dry_movement dm WHERE dm.site_id = s.id)
  UNION ALL
  -- 6. Cash on hand: the ledger against cash taken, less banked and paid out.
  SELECT 'Cash on hand (1000)', s.code || ': cash taken less banked and paid out',
         COALESCE((SELECT SUM(amount) FROM gl WHERE code = '1000' AND site_id = s.id), 0),
         COALESCE((SELECT -SUM(mm.amount) FROM money_movement mm, cut
                    WHERE mm.site_id = s.id AND mm.settlement = 'CASH' AND mm.recorded_at < cut.t), 0)
       - COALESCE((SELECT SUM(b.amount) FROM banking b, cut WHERE b.site_id = s.id AND b.banked_at < cut.t), 0)
       - COALESCE((SELECT SUM(e.amount) FROM expense e, cut WHERE e.site_id = s.id AND e.paid_from = 'TILL_CASH'
                      AND e.recorded_at < cut.t), 0),
         NULL::numeric, fn_tenant_currency()
    FROM site s
  UNION ALL
  -- 7. Transfers between sites: nothing should be left in transit.
  SELECT 'Transfers in transit (2200)', 'should be nil across the company',
         COALESCE((SELECT SUM(amount) FROM gl WHERE code = '2200'), 0), 0::numeric,
         COALESCE((SELECT SUM(amount) FROM gl WHERE code = '2200'), 0), fn_tenant_currency()
  UNION ALL
  -- 8. Payables: the control account against invoices less payments, by supplier.
  SELECT 'Payables (2000)', su.name || ': invoices less payments',
         COALESCE((SELECT -SUM(amount) FROM gl WHERE code = '2000' AND supplier_id = su.id), 0),
         COALESCE((SELECT SUM(i.amount) FROM supplier_invoice i, cut WHERE i.supplier_id = su.id AND i.recorded_at < cut.t), 0)
       - COALESCE((SELECT SUM(p.amount) FROM supplier_payment p, cut WHERE p.supplier_id = su.id AND p.recorded_at < cut.t), 0)
       + COALESCE((SELECT SUM(e.amount) FROM expense e, cut WHERE e.supplier_id = su.id AND e.paid_from = 'CREDIT'
                      AND e.recorded_at < cut.t), 0),
         NULL::numeric, fn_tenant_currency()
    FROM supplier su
   WHERE EXISTS (SELECT 1 FROM supplier_invoice i WHERE i.supplier_id = su.id)
      OR EXISTS (SELECT 1 FROM expense e WHERE e.supplier_id = su.id AND e.paid_from = 'CREDIT')
  UNION ALL
  -- 9. Received, not invoiced, by supplier: what was delivered (as loaded, at
  -- cost) against what their invoices have claimed.
  SELECT 'Received, not invoiced (2010)', su.name || ': delivered against invoiced',
         COALESCE((SELECT -SUM(amount) FROM gl WHERE code = '2010' AND supplier_id = su.id), 0),
         COALESCE((SELECT SUM(round(COALESCE(dl.loaded_litres, fm.litres) * fm.unit_cost, 2))
                     FROM fuel_movement fm JOIN delivery_line dl ON dl.id = fm.delivery_line_id
                     JOIN delivery d ON d.id = dl.delivery_id, cut
                    WHERE fm.kind = 'DELIVERY_IN' AND d.supplier_id = su.id AND fm.occurred_at < cut.t), 0)
       - COALESCE((SELECT SUM(i.amount) FROM supplier_invoice i, cut WHERE i.supplier_id = su.id AND i.recorded_at < cut.t), 0),
         NULL::numeric, fn_tenant_currency()
    FROM supplier su
   WHERE EXISTS (SELECT 1 FROM delivery d WHERE d.supplier_id = su.id)
  UNION ALL
  -- 10. Shop purchases received with no supplier named, waiting for an invoice.
  SELECT 'Received, not invoiced (2010)', 'shop purchases, no supplier named',
         COALESCE((SELECT -SUM(amount) FROM gl WHERE code = '2010' AND supplier_id IS NULL), 0), NULL::numeric,
         NULL::numeric, fn_tenant_currency()
$$;

CREATE OR REPLACE FUNCTION fn_gl_controls_checked(p_as_of date)
RETURNS TABLE (control text, detail text, ledger numeric, record numeric, difference numeric, unit text, ok boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE c.control WHEN 'Trial balance' THEN 'Journals balance' ELSE c.control END,
         CASE c.control WHEN 'Trial balance' THEN 'every journal: debits equal credits' ELSE c.detail END,
         c.ledger, c.record,
         COALESCE(c.difference, CASE WHEN c.record IS NOT NULL THEN c.ledger - c.record END),
         c.unit,
         CASE WHEN c.record IS NULL AND c.difference IS NULL THEN NULL
              ELSE abs(COALESCE(c.difference, c.ledger - c.record)) < 0.005 END
    FROM fn_gl_controls(p_as_of) c
  UNION ALL
  SELECT CASE ma.kind WHEN 'BANK' THEN 'Bank (1010)' ELSE 'Mobile money (1020)' END,
         ma.name || ': ' || CASE WHEN r.unmatched_statement + r.stale_book = 0
                                 THEN 'every statement line is in the books'
                                      || CASE WHEN r.unmatched_book > 0 THEN ' (' || r.unmatched_book || ' in transit)' ELSE '' END
                                 ELSE r.unmatched_statement || ' statement line(s) not in the books, '
                                      || r.stale_book || ' book item(s) not on the statement' END,
         r.book_balance, r.statement_balance,
         r.book_balance - r.statement_balance, fn_tenant_currency(),
         r.unmatched_statement = 0 AND r.stale_book = 0 AND abs(r.difference) < 0.005
    FROM money_account ma CROSS JOIN LATERAL fn_bank_reconciliation(ma.id, p_as_of) r
   WHERE EXISTS (SELECT 1 FROM bank_statement s WHERE s.money_account_id = ma.id)
$$;
ALTER FUNCTION fn_gl_controls_checked(date) OWNER TO fcms_ledger;

-- The platform's company list says each company's clock.
DROP FUNCTION IF EXISTS fn_platform_companies();
CREATE FUNCTION fn_platform_companies()
RETURNS TABLE (id uuid, name text, legal_name text, registration_no text,
               country_code text, base_currency text, default_tz text, head_office_id uuid,
               head_office_name text, site_count int, staff_count int,
               is_active boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
BEGIN
  PERFORM fn_platform_assert_admin();
  RETURN QUERY
  SELECT t.id, t.name, t.legal_name, t.registration_no,
         t.country_code::text, t.base_currency::text, t.default_tz, t.head_office_id, ho.name,
         (SELECT count(*) FROM site s
           WHERE s.tenant_id = t.id AND s.kind <> 'HEAD_OFFICE')::int,
         (SELECT count(*) FROM staff st
           WHERE st.tenant_id = t.id AND st.is_active)::int,
         t.is_active
    FROM tenant t
    LEFT JOIN site ho ON ho.id = t.head_office_id
   ORDER BY t.name;
END $$;
ALTER FUNCTION fn_platform_companies() OWNER TO fcms_platform;
REVOKE ALL ON FUNCTION fn_platform_companies() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_platform_companies() TO fcms_app;
