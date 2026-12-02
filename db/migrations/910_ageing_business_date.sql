-- =============================================================================
-- FCMS v2 -- 910_ageing_business_date.sql
--
-- Credit ages by the station's day, as the statement now does (900). A sale
-- at 02:00 belongs to the night before; aged from its calendar date it was a
-- day younger than its own shift says, and could sit in the wrong bucket on a
-- boundary. The receivables reconciliation took every site's cut at midnight
-- in Kampala; each row is now taken by its own site's day, as the ledger is.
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
  -- (910) Days old by the station's day: a sale at 02:00 is a day older than
  -- its calendar date says, as its shift counted it.
  (fn_business_date(s.site_id, now()) - fn_business_date(s.site_id, s.recorded_at)) AS age_days,
  s.source
FROM sales s
LEFT JOIN receipts r ON r.customer_id = s.customer_id;

CREATE OR REPLACE FUNCTION fn_ar_reconciliation(p_as_of date)
RETURNS TABLE (customer_id uuid, code text, name text, credit_limit numeric, billed numeric, paid numeric,
               subledger numeric, ledger numeric, difference numeric, in_open_shifts numeric,
               current_0_30 numeric, days_31_60 numeric, days_61_90 numeric, over_90 numeric,
               last_payment date, oldest_unpaid date)
LANGUAGE sql STABLE AS $$
  -- (910) Everything is taken as at the end of p_as_of by the day of its own site,
  -- as the ledger is (posting_date <= p_as_of); the cut used to be midnight
  -- in one timezone for every site.
  -- A credit sale reaches the books when its shift is declared: until then it
  -- is on the account of the customer but not in the ledger -- a timing
  -- difference, shown on its own (in_open_shifts), never mixed in.
  WITH pending AS (
    SELECT cs.customer_id, SUM(cs.amount) AS amount FROM credit_sale cs JOIN shift sh ON sh.id = cs.shift_id
     WHERE fn_business_date(cs.site_id, cs.recorded_at) <= p_as_of AND sh.state IN ('OPEN', 'COUNTING') GROUP BY cs.customer_id),
  charges AS (
    SELECT cs.customer_id, cs.recorded_at AS at, cs.id, cs.amount,
           fn_business_date(cs.site_id, cs.recorded_at) AS day FROM credit_sale cs
      LEFT JOIN shift sh ON sh.id = cs.shift_id
     WHERE fn_business_date(cs.site_id, cs.recorded_at) <= p_as_of AND (sh.id IS NULL OR sh.state NOT IN ('OPEN', 'COUNTING'))
       AND cs.bulk_sale_id IS NULL      -- a depot load is billed once, below
    UNION ALL
    SELECT bs.customer_id, bs.loaded_at, bs.id, bs.amount,
           fn_business_date(bs.site_id, bs.loaded_at) FROM bulk_sale bs
     WHERE bs.payment_terms = 'CREDIT' AND fn_business_date(bs.site_id, bs.loaded_at) <= p_as_of),
  paid AS (
    SELECT cp.customer_id, SUM(cp.amount) AS amount,
           max(fn_customer_business_date(cp.customer_id, cp.received_at)) AS last_day
      FROM credit_payment cp WHERE fn_customer_business_date(cp.customer_id, cp.received_at) <= p_as_of
     GROUP BY cp.customer_id),
  fifo AS (
    SELECT c.*, SUM(c.amount) OVER (PARTITION BY c.customer_id ORDER BY c.at, c.id) AS through
      FROM charges c),
  open_items AS (
    SELECT f.customer_id, f.at, f.day,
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
         COALESCE(SUM(o.outstanding) FILTER (WHERE p_as_of - o.day <= 30), 0),
         COALESCE(SUM(o.outstanding) FILTER (WHERE p_as_of - o.day BETWEEN 31 AND 60), 0),
         COALESCE(SUM(o.outstanding) FILTER (WHERE p_as_of - o.day BETWEEN 61 AND 90), 0),
         COALESCE(SUM(o.outstanding) FILTER (WHERE p_as_of - o.day > 90), 0),
         p.last_day,
         min(o.day) FILTER (WHERE o.outstanding > 0)
    FROM credit_customer cc
    LEFT JOIN paid p ON p.customer_id = cc.id
    LEFT JOIN gl ON gl.customer_id = cc.id
    LEFT JOIN open_items o ON o.customer_id = cc.id
   GROUP BY cc.id, cc.code, cc.name, cc.credit_limit, p.amount, p.last_day, gl.v
   ORDER BY cc.code
$$;
