-- =============================================================================
-- FCMS v2 -- 900_statement_business_date.sql
--
-- A customer's statement goes by the station's day, as the shifts and the
-- books do. A sale at 02:00 belongs to the night shift that began the evening
-- before; dated by the calendar it fell on the next day's statement, and a
-- statement for November could leave out a sale its own shift counted in
-- November. Every line now carries its business date: a sale and a depot load
-- by their site's day, a payment by the customer's site, or head office's for
-- a customer kept company-wide. The statement is filtered, ordered and
-- balanced by it. The clock time stays on the line.
-- =============================================================================

-- The day a moment belongs to for a customer: their site's business day, or
-- head office's when the customer belongs to no one site.
CREATE OR REPLACE FUNCTION fn_customer_business_date(p_customer uuid, p_at timestamptz)
RETURNS date LANGUAGE sql STABLE AS $$
  SELECT fn_business_date(
           COALESCE(c.site_id,
                    (SELECT h.id FROM site h WHERE h.tenant_id = c.tenant_id
                      ORDER BY (h.kind = 'HEAD_OFFICE') DESC, h.created_at LIMIT 1)),
           p_at)
    FROM credit_customer c WHERE c.id = p_customer
$$;
COMMENT ON FUNCTION fn_customer_business_date(uuid, timestamptz) IS
  'The business day a moment belongs to for a credit customer: their site''s, or head office''s.';
GRANT EXECUTE ON FUNCTION fn_customer_business_date(uuid, timestamptz) TO fcms_app, fcms_readonly;

CREATE OR REPLACE VIEW v_credit_statement AS
SELECT customer_id, tenant_id, at, kind, reference, vehicle, litres, debit, credit,
       SUM(debit - credit) OVER (
         PARTITION BY customer_id ORDER BY business_date, at, kind, reference
       ) AS running_balance,
       link,
       business_date
FROM (
  SELECT cs.customer_id, cs.tenant_id, cs.recorded_at AS at, 'FUEL' AS kind,
         COALESCE(cs.voucher_no, 'no voucher') AS reference,
         cv.plate_no AS vehicle, cs.litres,
         cs.amount AS debit, 0::numeric AS credit,
         '/shift-closure/reports?shift=' || cs.shift_id AS link,
         fn_business_date(cs.site_id, cs.recorded_at) AS business_date
    FROM credit_sale cs
    LEFT JOIN credit_vehicle cv ON cv.id = cs.vehicle_id
   WHERE cs.bulk_sale_id IS NULL      -- a depot load is listed once, as DEPOT_LOAD
  UNION ALL
  -- Depot loads on account: the invoice, the truck, the litres.
  SELECT bs.customer_id, bs.tenant_id, bs.loaded_at, 'DEPOT_LOAD',
         bs.invoice_no, bs.truck_reg, bs.litres,
         bs.amount, 0::numeric,
         '/depot?load=' || bs.id || '&from=' || fn_business_date(bs.site_id, bs.loaded_at),
         fn_business_date(bs.site_id, bs.loaded_at)
    FROM bulk_sale bs
   WHERE bs.payment_terms = 'CREDIT'
  UNION ALL
  SELECT cp.customer_id, cp.tenant_id, cp.received_at, 'PAYMENT',
         COALESCE(cp.reference, cp.method), NULL, NULL,
         0::numeric, cp.amount, NULL::text,
         fn_customer_business_date(cp.customer_id, cp.received_at)
    FROM credit_payment cp
) rows;
