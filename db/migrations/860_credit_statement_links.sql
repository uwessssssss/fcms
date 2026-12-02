-- A customer statement line names the record behind it.
--
-- A fuel purchase on account was a line with a voucher number and nothing to
-- open: the shift it was sold in, with its attendant and its pump, is where a
-- disputed voucher is settled. Depot loads and payments have no screen of
-- their own yet, so they carry no link rather than one that opens nothing.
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
  UNION ALL
  -- Depot loads on account: the invoice, the truck, the litres.
  SELECT bs.customer_id, bs.tenant_id, bs.loaded_at, 'DEPOT_LOAD',
         bs.invoice_no, bs.truck_reg, bs.litres,
         bs.amount, 0::numeric, NULL::text
    FROM bulk_sale bs
   WHERE bs.payment_terms = 'CREDIT'
  UNION ALL
  SELECT cp.customer_id, cp.tenant_id, cp.received_at, 'PAYMENT',
         COALESCE(cp.reference, cp.method), NULL, NULL,
         0::numeric, cp.amount, NULL::text
    FROM credit_payment cp
) rows;
