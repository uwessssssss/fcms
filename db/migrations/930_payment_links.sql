-- =============================================================================
-- FCMS v2 -- 930_payment_links.sql
--
-- A customer's payment has a page of its own (the credit customers screen,
-- ?payment=<id>): what it paid off, its journal, its bank line. The payment
-- line of a statement and the payment's journal in the books open it. The
-- statement line carries the id of its record, so a screen can find the
-- payment, sale or load behind a line without matching on text.
-- =============================================================================

CREATE OR REPLACE VIEW v_credit_statement AS
SELECT customer_id, tenant_id, at, kind, reference, vehicle, litres, debit, credit,
       SUM(debit - credit) OVER (
         PARTITION BY customer_id ORDER BY business_date, at, kind, reference
       ) AS running_balance,
       link,
       business_date,
       site_clock,
       record_id
FROM (
  SELECT cs.customer_id, cs.tenant_id, cs.recorded_at AS at, 'FUEL' AS kind,
         COALESCE(cs.voucher_no, 'no voucher') AS reference,
         cv.plate_no AS vehicle, cs.litres,
         cs.amount AS debit, 0::numeric AS credit,
         '/shift-closure/reports?shift=' || cs.shift_id AS link,
         fn_business_date(cs.site_id, cs.recorded_at) AS business_date,
         fn_site_clock(cs.site_id, cs.recorded_at) AS site_clock,
         cs.id AS record_id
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
         fn_site_clock(bs.site_id, bs.loaded_at),
         bs.id
    FROM bulk_sale bs
   WHERE bs.payment_terms = 'CREDIT'
  UNION ALL
  SELECT cp.customer_id, cp.tenant_id, cp.received_at, 'PAYMENT',
         COALESCE(cp.reference, cp.method), NULL, NULL,
         0::numeric, cp.amount,
         '/credit-customers?customer=' || cp.customer_id || '&payment=' || cp.id,
         fn_customer_business_date(cp.customer_id, cp.received_at),
         fn_site_clock(fn_customer_site(cp.customer_id), cp.received_at),
         cp.id
    FROM credit_payment cp
) rows;

CREATE OR REPLACE FUNCTION fn_gl_source_link(p_source text, p_source_id text)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE p_source
    WHEN 'shift' THEN
      (SELECT '/shift-closure/reports?shift=' || s.id FROM shift s WHERE s.id::text = p_source_id)
    WHEN 'fuel_movement' THEN
      (SELECT CASE
                WHEN fm.delivery_line_id IS NOT NULL THEN
                  (SELECT '/inventory/deliveries?delivery=' || dl.delivery_id || '&from='
                          || fn_business_date(d.site_id, COALESCE(d.decant_ended_at, d.arrived_at))
                     FROM delivery_line dl JOIN delivery d ON d.id = dl.delivery_id WHERE dl.id = fm.delivery_line_id)
                WHEN fm.bulk_sale_id IS NOT NULL THEN
                  (SELECT '/depot?load=' || b.id || '&from=' || fn_business_date(b.site_id, b.loaded_at) FROM bulk_sale b WHERE b.id = fm.bulk_sale_id)
                WHEN fm.shift_id IS NOT NULL THEN '/shift-closure/reports?shift=' || fm.shift_id
                WHEN fm.stock_transfer_id IS NOT NULL THEN '/depot'
                ELSE '/inventory/tanks?tank=' || fm.tank_id      -- an opening balance: its tank
              END
         FROM fuel_movement fm WHERE fm.id::text = p_source_id)
    WHEN 'bulk_sale' THEN
      (SELECT '/depot?load=' || b.id || '&from=' || fn_business_date(b.site_id, b.loaded_at) FROM bulk_sale b WHERE b.id::text = p_source_id)
    WHEN 'credit_payment' THEN
      (SELECT '/credit-customers?customer=' || cp.customer_id || '&payment=' || cp.id FROM credit_payment cp WHERE cp.id::text = p_source_id)
    WHEN 'expense' THEN
      (SELECT '/expenses?expense=' || e.id || '&from=' || e.business_date FROM expense e WHERE e.id::text = p_source_id)
    WHEN 'supplier_invoice' THEN
      (SELECT '/suppliers?supplier=' || i.supplier_id FROM supplier_invoice i WHERE i.id::text = p_source_id)
    WHEN 'supplier_payment' THEN
      (SELECT '/suppliers?supplier=' || p.supplier_id FROM supplier_payment p WHERE p.id::text = p_source_id)
    WHEN 'other_income' THEN
      (SELECT CASE WHEN o.shift_id IS NOT NULL THEN '/shift-closure/reports?shift=' || o.shift_id ELSE '/other-income' END
         FROM other_income o WHERE o.id::text = p_source_id)
    WHEN 'dry_movement' THEN
      (SELECT CASE WHEN m.shift_id IS NOT NULL THEN '/shift-closure/reports?shift=' || m.shift_id ELSE '/other-stocks' END
         FROM dry_movement m WHERE m.id::text = p_source_id)
    WHEN 'banking' THEN '/books?tab=recs'
    WHEN 'money_transfer' THEN '/books?tab=recs'
    WHEN 'bank_statement_line' THEN '/books?tab=recs'
  END
$$;
COMMENT ON FUNCTION fn_gl_source_link(text, text) IS
  'The screen that shows the record behind a journal: a ledger line opens its cause.';
GRANT EXECUTE ON FUNCTION fn_gl_source_link(text, text) TO fcms_app, fcms_readonly;
