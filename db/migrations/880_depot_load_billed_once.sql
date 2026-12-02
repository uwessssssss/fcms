-- =============================================================================
-- FCMS v2 -- 880_depot_load_billed_once.sql
--
-- A credit depot load was billed to the customer twice.
--
-- fn_record_bulk_credit (210) writes a credit_sale for every load on credit,
-- carrying bulk_sale_id. 440 then put credit depot loads on the customer's
-- account from bulk_sale directly, beside credit_sale -- without leaving out
-- the credit_sale rows that came from a load. Every load recorded through the
-- depot screen was counted in full twice: the balance, the ageing, the
-- headroom (so the credit limit refused loads it should have allowed), the
-- statement and the receivables reconciliation. The books were right: a load
-- posts once, from bulk_sale. The seeded demo loads never went through
-- fn_record_bulk_credit, which is why nothing showed it.
--
-- bulk_sale is the record of a load (invoice, truck, litres, cost); the
-- credit_sale beside it is how the forecourt-side lists see it. Every sum of
-- what a customer owes now reads credit_sale WHERE bulk_sale_id IS NULL, and
-- the load once from bulk_sale. Same columns, same order.
-- =============================================================================

CREATE OR REPLACE VIEW v_credit_sale_settlement AS
WITH charges AS (
  SELECT cs.id, cs.tenant_id, cs.site_id, cs.customer_id, cs.recorded_at,
         cs.voucher_no, cs.amount, 'FORECOURT'::text AS source
    FROM credit_sale cs
   WHERE cs.bulk_sale_id IS NULL      -- a depot load is billed once, below
  UNION ALL
  SELECT bs.id, bs.tenant_id, bs.site_id, bs.customer_id, bs.loaded_at,
         bs.invoice_no, bs.amount, 'DEPOT'::text
    FROM bulk_sale bs
   WHERE bs.payment_terms = 'CREDIT'
), sales AS (
  SELECT c.*,
         -- Everything billed up to and including this charge, pump and depot alike.
         SUM(c.amount) OVER (
           PARTITION BY c.customer_id
           ORDER BY c.recorded_at, c.id
           ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
         ) AS billed_through
    FROM charges c
), receipts AS (
  SELECT customer_id, SUM(amount) AS paid
    FROM credit_payment GROUP BY customer_id
)
SELECT
  s.id                          AS credit_sale_id,
  s.tenant_id,
  s.site_id,
  s.customer_id,
  s.recorded_at,
  s.voucher_no,
  s.amount,
  GREATEST(0, LEAST(s.amount,
    COALESCE(r.paid, 0) - (s.billed_through - s.amount)))          AS settled,
  s.amount - GREATEST(0, LEAST(s.amount,
    COALESCE(r.paid, 0) - (s.billed_through - s.amount)))          AS outstanding,
  (current_date - s.recorded_at::date)                             AS age_days,
  s.source
FROM sales s
LEFT JOIN receipts r ON r.customer_id = s.customer_id;

CREATE OR REPLACE VIEW v_credit_ageing AS
WITH charges AS (
  SELECT tenant_id, customer_id, amount, recorded_at AS at FROM credit_sale
   WHERE bulk_sale_id IS NULL        -- a depot load is billed once, below
  UNION ALL
  SELECT tenant_id, customer_id, amount, loaded_at FROM bulk_sale WHERE payment_terms = 'CREDIT'
), billed AS (
  SELECT tenant_id, customer_id, SUM(amount) AS billed, min(at) AS oldest
    FROM charges GROUP BY tenant_id, customer_id
), paid AS (
  SELECT tenant_id, customer_id, SUM(amount) AS paid
    FROM credit_payment GROUP BY tenant_id, customer_id
)
SELECT c.id AS customer_id,
       c.tenant_id,
       c.code,
       c.name,
       c.credit_limit,
       COALESCE(b.billed, 0::numeric) AS billed,
       COALESCE(p.paid, 0::numeric)   AS paid,
       COALESCE(b.billed, 0::numeric) - COALESCE(p.paid, 0::numeric) AS balance,
       c.credit_limit - (COALESCE(b.billed, 0::numeric) - COALESCE(p.paid, 0::numeric)) AS headroom,
       b.oldest AS oldest_invoice
  FROM credit_customer c
  LEFT JOIN billed b ON b.customer_id = c.id
  LEFT JOIN paid p   ON p.customer_id = c.id;

CREATE OR REPLACE VIEW v_credit_ageing_buckets AS
WITH paid_ahead AS (
  -- Paid beyond everything billed, pump and depot alike: money the customer
  -- has on account. Kept OUT of balance -- a prepayment is owed to them, a
  -- liability, and netting it would understate receivables.
  SELECT c.id AS customer_id,
         GREATEST(0,
           COALESCE((SELECT SUM(amount) FROM credit_payment p WHERE p.customer_id = c.id), 0)
         - COALESCE((SELECT SUM(amount) FROM credit_sale cs WHERE cs.customer_id = c.id AND cs.bulk_sale_id IS NULL), 0)
         - COALESCE((SELECT SUM(amount) FROM bulk_sale bs
                      WHERE bs.customer_id = c.id AND bs.payment_terms = 'CREDIT'), 0)) AS amount
    FROM credit_customer c
)
SELECT
  c.id                                   AS customer_id,
  c.tenant_id,
  c.code,
  c.name,
  c.credit_limit,
  c.payment_terms_days,
  COALESCE(SUM(s.outstanding), 0)                                   AS balance,
  COALESCE(SUM(s.outstanding) FILTER (WHERE s.age_days <= 30), 0)   AS current_30,
  COALESCE(SUM(s.outstanding) FILTER (WHERE s.age_days BETWEEN 31 AND 60), 0)  AS days_31_60,
  COALESCE(SUM(s.outstanding) FILTER (WHERE s.age_days BETWEEN 61 AND 90), 0)  AS days_61_90,
  COALESCE(SUM(s.outstanding) FILTER (WHERE s.age_days > 90), 0)    AS over_90,
  MAX(s.age_days) FILTER (WHERE s.outstanding > 0)                  AS oldest_days,
  -- Past their own agreed terms, which is the number that starts a
  -- conversation. A 30-day customer at 45 days is late; a 60-day customer at
  -- 45 days is not, and treating them the same loses you one of them.
  COALESCE(SUM(s.outstanding) FILTER (
    WHERE s.age_days > c.payment_terms_days), 0)                    AS past_terms,
  -- Money paid ahead is room to buy with: it was ignored, understating it.
  c.credit_limit - COALESCE(SUM(s.outstanding), 0) + COALESCE(MAX(pa.amount), 0) AS headroom,
  c.is_active,
  COALESCE(MAX(pa.amount), 0)                                       AS unapplied_credit
FROM credit_customer c
LEFT JOIN v_credit_sale_settlement s
       ON s.customer_id = c.id AND s.outstanding > 0
LEFT JOIN paid_ahead pa ON pa.customer_id = c.id
GROUP BY c.id, c.tenant_id, c.code, c.name, c.credit_limit,
         c.payment_terms_days, c.is_active;

CREATE OR REPLACE FUNCTION fn_customer_headroom(p_customer_id uuid)
RETURNS TABLE (name text, headroom numeric, balance numeric)
LANGUAGE plpgsql AS $$
DECLARE v_limit numeric; v_name text; v_owed numeric; v_ahead numeric;
BEGIN
  SELECT c.name, c.credit_limit INTO v_name, v_limit
    FROM credit_customer c WHERE c.id = p_customer_id
     FOR UPDATE;
  IF v_name IS NULL THEN
    RAISE EXCEPTION 'CUSTOMER_NOT_FOUND: no credit customer with that id'
      USING ERRCODE = 'no_data_found';
  END IF;
  SELECT COALESCE(SUM(s.outstanding), 0) INTO v_owed
    FROM v_credit_sale_settlement s WHERE s.customer_id = p_customer_id;
  SELECT amount INTO v_ahead FROM (
    SELECT GREATEST(0,
      COALESCE((SELECT SUM(amount) FROM credit_payment WHERE customer_id = p_customer_id), 0)
    - COALESCE((SELECT SUM(amount) FROM credit_sale  WHERE customer_id = p_customer_id AND bulk_sale_id IS NULL), 0)
    - COALESCE((SELECT SUM(amount) FROM bulk_sale    WHERE customer_id = p_customer_id
                                                       AND payment_terms = 'CREDIT'), 0)) AS amount) x;
  -- balance is NET here -- negative when the customer is in credit -- so the
  -- flag and the screen say what the account actually stands at.
  RETURN QUERY SELECT v_name, v_limit - v_owed + v_ahead, v_owed - v_ahead;
END $$;

CREATE OR REPLACE FUNCTION fn_ar_reconciliation(p_as_of date)
RETURNS TABLE (customer_id uuid, code text, name text, credit_limit numeric, billed numeric, paid numeric,
               subledger numeric, ledger numeric, difference numeric, in_open_shifts numeric,
               current_0_30 numeric, days_31_60 numeric, days_61_90 numeric, over_90 numeric,
               last_payment date, oldest_unpaid date)
LANGUAGE sql STABLE AS $$
  WITH cut AS (SELECT ((p_as_of + 1)::timestamp AT TIME ZONE 'Africa/Kampala') AS t),
  -- A credit sale reaches the books when its shift is declared: until then it
  -- is on the account of the customer but not in the ledger -- a timing
  -- difference, shown on its own (in_open_shifts), never mixed in.
  pending AS (
    SELECT cs.customer_id, SUM(cs.amount) AS amount FROM credit_sale cs JOIN shift sh ON sh.id = cs.shift_id, cut
     WHERE cs.recorded_at < cut.t AND sh.state IN ('OPEN', 'COUNTING') GROUP BY cs.customer_id),
  charges AS (
    SELECT cs.customer_id, cs.recorded_at AS at, cs.id, cs.amount FROM credit_sale cs
      LEFT JOIN shift sh ON sh.id = cs.shift_id, cut
     WHERE cs.recorded_at < cut.t AND (sh.id IS NULL OR sh.state NOT IN ('OPEN', 'COUNTING'))
       AND cs.bulk_sale_id IS NULL      -- a depot load is billed once, below
    UNION ALL
    SELECT bs.customer_id, bs.loaded_at, bs.id, bs.amount FROM bulk_sale bs, cut
     WHERE bs.payment_terms = 'CREDIT' AND bs.loaded_at < cut.t),
  paid AS (
    SELECT cp.customer_id, SUM(cp.amount) AS amount, max(cp.received_at) AS last_at
      FROM credit_payment cp, cut WHERE cp.received_at < cut.t GROUP BY cp.customer_id),
  fifo AS (
    SELECT c.*, SUM(c.amount) OVER (PARTITION BY c.customer_id ORDER BY c.at, c.id) AS through
      FROM charges c),
  open_items AS (
    SELECT f.customer_id, f.at,
           f.amount - GREATEST(0, LEAST(f.amount, COALESCE(p.amount, 0) - (f.through - f.amount))) AS outstanding
      FROM fifo f LEFT JOIN paid p ON p.customer_id = f.customer_id),
  gl AS (
    SELECT l.customer_id, SUM(l.amount) AS v
      FROM gl_line l JOIN gl_journal j ON j.id = l.journal_id JOIN gl_account a ON a.id = l.account_id
     WHERE a.code = '1100' AND j.posting_date <= p_as_of GROUP BY l.customer_id)
  SELECT cc.id, cc.code, cc.name, cc.credit_limit,
         COALESCE((SELECT SUM(amount) FROM charges c WHERE c.customer_id = cc.id), 0),
         COALESCE(p.amount, 0),
         COALESCE((SELECT SUM(amount) FROM charges c WHERE c.customer_id = cc.id), 0) - COALESCE(p.amount, 0),
         COALESCE(gl.v, 0),
         COALESCE(gl.v, 0)
           - (COALESCE((SELECT SUM(amount) FROM charges c WHERE c.customer_id = cc.id), 0) - COALESCE(p.amount, 0)),
         COALESCE((SELECT amount FROM pending pd WHERE pd.customer_id = cc.id), 0),
         COALESCE(SUM(o.outstanding) FILTER (WHERE p_as_of - (o.at AT TIME ZONE 'Africa/Kampala')::date <= 30), 0),
         COALESCE(SUM(o.outstanding) FILTER (WHERE p_as_of - (o.at AT TIME ZONE 'Africa/Kampala')::date BETWEEN 31 AND 60), 0),
         COALESCE(SUM(o.outstanding) FILTER (WHERE p_as_of - (o.at AT TIME ZONE 'Africa/Kampala')::date BETWEEN 61 AND 90), 0),
         COALESCE(SUM(o.outstanding) FILTER (WHERE p_as_of - (o.at AT TIME ZONE 'Africa/Kampala')::date > 90), 0),
         (p.last_at AT TIME ZONE 'Africa/Kampala')::date,
         (min(o.at) FILTER (WHERE o.outstanding > 0) AT TIME ZONE 'Africa/Kampala')::date
    FROM credit_customer cc
    LEFT JOIN paid p ON p.customer_id = cc.id
    LEFT JOIN gl ON gl.customer_id = cc.id
    LEFT JOIN open_items o ON o.customer_id = cc.id
   GROUP BY cc.id, cc.code, cc.name, cc.credit_limit, p.amount, p.last_at, gl.v
   ORDER BY cc.code
$$;

CREATE OR REPLACE VIEW v_credit_statement AS
SELECT customer_id, tenant_id, at, kind, reference, vehicle, litres, debit, credit,
       SUM(debit - credit) OVER (
         PARTITION BY customer_id ORDER BY at, kind, reference
       ) AS running_balance,
       link
FROM (
  SELECT cs.customer_id, cs.tenant_id, cs.recorded_at AS at, 'FUEL' AS kind,
         COALESCE(cs.voucher_no, 'no voucher') AS reference,
         cv.plate_no AS vehicle, cs.litres,
         cs.amount AS debit, 0::numeric AS credit,
         '/shift-closure/reports?shift=' || cs.shift_id AS link
    FROM credit_sale cs
    LEFT JOIN credit_vehicle cv ON cv.id = cs.vehicle_id
   WHERE cs.bulk_sale_id IS NULL      -- a depot load is listed once, as DEPOT_LOAD
  UNION ALL
  -- Depot loads on account: the invoice, the truck, the litres.
  SELECT bs.customer_id, bs.tenant_id, bs.loaded_at, 'DEPOT_LOAD',
         bs.invoice_no, bs.truck_reg, bs.litres,
         bs.amount, 0::numeric,
         '/depot?load=' || bs.id || '&from=' || fn_business_date(bs.site_id, bs.loaded_at)
    FROM bulk_sale bs
   WHERE bs.payment_terms = 'CREDIT'
  UNION ALL
  SELECT cp.customer_id, cp.tenant_id, cp.received_at, 'PAYMENT',
         COALESCE(cp.reference, cp.method), NULL, NULL,
         0::numeric, cp.amount, NULL::text
    FROM credit_payment cp
) rows;

CREATE OR REPLACE FUNCTION fn_record_bulk_credit(p_bulk_sale_id uuid)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  v_bs       bulk_sale%ROWTYPE;
  v_id       uuid;
  v_name     text;
  v_headroom numeric;
  v_balance  numeric;
BEGIN
  SELECT * INTO v_bs FROM bulk_sale WHERE id = p_bulk_sale_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'BULK_SALE_NOT_FOUND: %', p_bulk_sale_id;
  END IF;

  IF v_bs.payment_terms <> 'CREDIT' THEN
    RETURN NULL;      -- cash and prepaid loads owe nothing
  END IF;

  SELECT h.name, h.headroom, h.balance
    INTO v_name, v_headroom, v_balance
    FROM fn_customer_headroom(v_bs.customer_id) h;

  -- Checked here rather than in the application, because a load can also be
  -- recorded by an import or a script and the limit has to hold either way.
  -- (880) The load is already in bulk_sale, so the headroom read here already
  -- has it taken off: over the limit is headroom below zero. Comparing the
  -- load against it again asked for twice the load's room.
  IF v_headroom < 0 THEN
    RAISE EXCEPTION
      'CREDIT_LIMIT_EXCEEDED: % has % of headroom and this load is %. '
      'Take a payment first, or a director has to raise the limit.',
      v_name, round(v_headroom + v_bs.amount, 0), round(v_bs.amount, 0)
      USING ERRCODE = 'check_violation';
  END IF;

  -- staff_id is who made the sale. credit_sale has no separate recorded_by,
  -- deliberately: two author columns is two answers to one question.
  INSERT INTO credit_sale (tenant_id, site_id, shift_id, customer_id, vehicle_id,
                           nozzle_id, product_id, litres, unit_price, amount,
                           voucher_no, staff_id, bulk_sale_id, recorded_at)
  VALUES (v_bs.tenant_id, v_bs.site_id, NULL, v_bs.customer_id, NULL,
          NULL, v_bs.product_id, v_bs.litres, v_bs.unit_price, v_bs.amount,
          v_bs.invoice_no, v_bs.recorded_by, v_bs.id, v_bs.loaded_at)
  RETURNING id INTO v_id;

  RETURN v_id;
END $$;
