-- =============================================================================
-- FCMS v2 -- 920_site_clock.sql
--
-- A time on a record is read on the clock of the site where it happened.
-- Screens wrote times in the viewer's own timezone: right in Kampala, but a
-- director abroad read a load at 08:27 as 05:27, and a site in another zone
-- would read every time wrong. The server knows each site's timezone; it now
-- hands the time over already read on that clock.
-- =============================================================================

-- The time of day at a site, as its own clock shows it.
CREATE OR REPLACE FUNCTION fn_site_clock(p_site uuid, p_at timestamptz)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT to_char(p_at AT TIME ZONE s.timezone, 'HH24:MI') FROM site s WHERE s.id = p_site
$$;
COMMENT ON FUNCTION fn_site_clock(uuid, timestamptz) IS
  'The time of day of a moment on a site''s own clock, HH24:MI.';
GRANT EXECUTE ON FUNCTION fn_site_clock(uuid, timestamptz) TO fcms_app, fcms_readonly;

-- The site a credit customer's day and clock are read at: their own, or head
-- office's for a customer kept company-wide (as fn_customer_business_date).
CREATE OR REPLACE FUNCTION fn_customer_site(p_customer uuid)
RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT COALESCE(c.site_id,
                  (SELECT h.id FROM site h WHERE h.tenant_id = c.tenant_id
                    ORDER BY (h.kind = 'HEAD_OFFICE') DESC, h.created_at LIMIT 1))
    FROM credit_customer c WHERE c.id = p_customer
$$;
GRANT EXECUTE ON FUNCTION fn_customer_site(uuid) TO fcms_app, fcms_readonly;

CREATE OR REPLACE VIEW v_credit_statement AS
SELECT customer_id, tenant_id, at, kind, reference, vehicle, litres, debit, credit,
       SUM(debit - credit) OVER (
         PARTITION BY customer_id ORDER BY business_date, at, kind, reference
       ) AS running_balance,
       link,
       business_date,
       site_clock
FROM (
  SELECT cs.customer_id, cs.tenant_id, cs.recorded_at AS at, 'FUEL' AS kind,
         COALESCE(cs.voucher_no, 'no voucher') AS reference,
         cv.plate_no AS vehicle, cs.litres,
         cs.amount AS debit, 0::numeric AS credit,
         '/shift-closure/reports?shift=' || cs.shift_id AS link,
         fn_business_date(cs.site_id, cs.recorded_at) AS business_date,
         fn_site_clock(cs.site_id, cs.recorded_at) AS site_clock
    FROM credit_sale cs
    LEFT JOIN credit_vehicle cv ON cv.id = cs.vehicle_id
   WHERE cs.bulk_sale_id IS NULL      -- a depot load is listed once, as DEPOT_LOAD
  UNION ALL
  -- Depot loads on account: the invoice, the truck, the litres.
  SELECT bs.customer_id, bs.tenant_id, bs.loaded_at, 'DEPOT_LOAD',
         bs.invoice_no, bs.truck_reg, bs.litres,
         bs.amount, 0::numeric,
         '/depot?load=' || bs.id || '&from=' || fn_business_date(bs.site_id, bs.loaded_at),
         fn_business_date(bs.site_id, bs.loaded_at),
         fn_site_clock(bs.site_id, bs.loaded_at)
    FROM bulk_sale bs
   WHERE bs.payment_terms = 'CREDIT'
  UNION ALL
  SELECT cp.customer_id, cp.tenant_id, cp.received_at, 'PAYMENT',
         COALESCE(cp.reference, cp.method), NULL, NULL,
         0::numeric, cp.amount, NULL::text,
         fn_customer_business_date(cp.customer_id, cp.received_at),
         fn_site_clock(fn_customer_site(cp.customer_id), cp.received_at)
    FROM credit_payment cp
) rows;
