-- =============================================================================
-- FCMS v2 -- 1210_history_screens.sql   (history speed, 21 Dec 2026)
--
-- The losses screens slowed down as history grew: the running (cumulative)
-- loss and any range of a year took 1.5 s on a year of data, the directors'
-- report 2.9 s. Row security puts a company filter on every table, the
-- planner then guessed one row for the tank-days, and joined the day's sales,
-- depot loads, deliveries and book value to them row by row: 1460 tank-days
-- against 730 aggregates, four times, threw away 3 million rows. The same
-- query with hash joins answers in 0.1 s. The function now plans without
-- nested loops. The query itself is unchanged, so the rows are the same.
-- =============================================================================

ALTER FUNCTION fn_daily_stock_loss(date, date) SET enable_nestloop = off;

-- The books' controls read the whole ledger to the day once for every figure:
-- the trial balance, each tank, each site, each supplier, and the customers'
-- accounts three times over. 0.5 s on a year, growing with every month. The
-- ledger is now summed once by account and by tank, site and supplier, and the
-- customers' accounts are read once. Sums of the same lines: same figures.
CREATE OR REPLACE FUNCTION fn_gl_controls(p_as_of date)
 RETURNS TABLE(control text, detail text, ledger numeric, record numeric, difference numeric, unit text)
 LANGUAGE sql
 STABLE
AS $function$
  WITH gl AS MATERIALIZED (
    -- (1210) The ledger to the day, summed once by account and by what the
    -- controls below pick out (tank, site, supplier): each control then reads a
    -- few rows, not every line again. Sums of sums, so the same figures.
    SELECT a.code, l.tank_id, l.site_id, l.supplier_id, SUM(l.amount) AS amount, SUM(l.qty) AS qty
      FROM gl_line l
      JOIN gl_journal j ON j.id = l.journal_id JOIN gl_account a ON a.id = l.account_id
     WHERE j.posting_date <= p_as_of
     GROUP BY a.code, l.tank_id, l.site_id, l.supplier_id),
  ar AS MATERIALIZED (
    -- (1210) The customers' accounts once, not three times.
    SELECT COALESCE(SUM(ledger), 0) AS ledger, COALESCE(SUM(subledger), 0) AS subledger,
           COALESCE(SUM(difference), 0) AS difference
      FROM fn_ar_reconciliation(p_as_of))
  -- 1. The books balance.
  SELECT 'Trial balance', 'debits less credits', COALESCE((SELECT SUM(amount) FROM gl), 0), 0::numeric,
         COALESCE((SELECT SUM(amount) FROM gl), 0), fn_tenant_currency()
  UNION ALL
  -- 2. Receivables: the control account against the customers' accounts.
  SELECT 'Receivables (1100)', 'against every customer''s account',
         (SELECT ledger FROM ar), (SELECT subledger FROM ar), (SELECT difference FROM ar), fn_tenant_currency()
  UNION ALL
  -- 3. Staff shortages: the control account against what is still owed.
  SELECT 'Staff shortages (1110)', 'against shortages less recoveries',
         COALESCE((SELECT SUM(amount) FROM gl WHERE code = '1110'), 0),
         COALESCE((SELECT SUM(ss.amount) FROM staff_shortage ss WHERE fn_record_date(ss.site_id, ss.created_at, ss.shift_id) <= p_as_of), 0)
       - COALESCE((SELECT SUM(sr.amount) FROM shortage_recovery sr WHERE fn_record_date((SELECT st.site_id FROM staff st WHERE st.id = sr.staff_id), sr.recovered_at) <= p_as_of), 0),
         COALESCE((SELECT SUM(amount) FROM gl WHERE code = '1110'), 0)
       - (COALESCE((SELECT SUM(ss.amount) FROM staff_shortage ss WHERE fn_record_date(ss.site_id, ss.created_at, ss.shift_id) <= p_as_of), 0)
        - COALESCE((SELECT SUM(sr.amount) FROM shortage_recovery sr WHERE fn_record_date((SELECT st.site_id FROM staff st WHERE st.id = sr.staff_id), sr.recovered_at) <= p_as_of), 0)), fn_tenant_currency()
  UNION ALL
  -- 4. Fuel stock: the ledger's litres in each tank against its last dip.
  SELECT 'Fuel stock (1200)', t.code || ' litres against the last dip',
         COALESCE((SELECT SUM(qty) FROM gl WHERE code = '1200' AND tank_id = t.id), 0),
         d.product_litres,
         COALESCE((SELECT SUM(qty) FROM gl WHERE code = '1200' AND tank_id = t.id), 0) - d.product_litres, 'L'
    FROM tank t
    CROSS JOIN LATERAL (SELECT dr.product_litres FROM dip_reading dr
                         WHERE dr.tank_id = t.id AND dr.context = 'SHIFT_CLOSE' AND fn_record_date(dr.site_id, dr.captured_at, dr.shift_id) <= p_as_of
                         ORDER BY dr.captured_at DESC LIMIT 1) d
  UNION ALL
  -- 5. Shop stock: items in the ledger against items on hand.
  SELECT 'Shop stock (1210)', s.code || ': items against stock on hand',
         COALESCE((SELECT SUM(qty) FROM gl WHERE code = '1210' AND site_id = s.id), 0),
         COALESCE((SELECT SUM(dm.signed_qty) FROM dry_movement dm WHERE dm.site_id = s.id AND fn_record_date(dm.site_id, dm.occurred_at, dm.shift_id) <= p_as_of), 0),
         COALESCE((SELECT SUM(qty) FROM gl WHERE code = '1210' AND site_id = s.id), 0)
       - COALESCE((SELECT SUM(dm.signed_qty) FROM dry_movement dm WHERE dm.site_id = s.id AND fn_record_date(dm.site_id, dm.occurred_at, dm.shift_id) <= p_as_of), 0),
         'items'
    FROM site s WHERE EXISTS (SELECT 1 FROM dry_movement dm WHERE dm.site_id = s.id)
  UNION ALL
  -- 6. Cash on hand: the ledger against cash taken, less banked and paid out.
  SELECT 'Cash on hand (1000)', s.code || ': cash taken less banked and paid out',
         COALESCE((SELECT SUM(amount) FROM gl WHERE code = '1000' AND site_id = s.id), 0),
         COALESCE((SELECT -SUM(mm.amount) FROM money_movement mm
                    WHERE mm.site_id = s.id AND mm.settlement = 'CASH' AND fn_record_date(mm.site_id, mm.recorded_at, mm.shift_id) <= p_as_of), 0)
         -- (890) A depot load paid in cash is cash taken, as a forecourt sale is.
       + COALESCE((SELECT SUM(bs.amount) FROM bulk_sale bs
                    WHERE bs.site_id = s.id AND bs.payment_terms = 'CASH' AND fn_record_date(bs.site_id, bs.loaded_at) <= p_as_of), 0)
       - COALESCE((SELECT SUM(b.amount) FROM banking b WHERE b.site_id = s.id AND fn_record_date(b.site_id, b.banked_at) <= p_as_of), 0)
       - COALESCE((SELECT SUM(e.amount) FROM expense e WHERE e.site_id = s.id AND e.paid_from = 'TILL_CASH'
                      AND fn_record_date(e.site_id, e.recorded_at) <= p_as_of), 0),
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
         COALESCE((SELECT SUM(i.amount) FROM supplier_invoice i WHERE i.supplier_id = su.id AND fn_record_date(i.site_id, i.recorded_at) <= p_as_of), 0)
       - COALESCE((SELECT SUM(p.amount) FROM supplier_payment p WHERE p.supplier_id = su.id AND fn_record_date(p.site_id, p.recorded_at) <= p_as_of), 0)
         -- (1010) what was owed, or paid ahead, at go-live
       + COALESCE((SELECT SUM(ob.amount) FROM opening_balance ob
                    WHERE ob.kind = 'SUPPLIER' AND ob.supplier_id = su.id AND ob.voided_at IS NULL AND ob.as_of <= p_as_of), 0)
       + COALESCE((SELECT SUM(e.amount) FROM expense e WHERE e.supplier_id = su.id AND e.paid_from = 'CREDIT'
                      AND fn_record_date(e.site_id, e.recorded_at) <= p_as_of), 0),
         NULL::numeric, fn_tenant_currency()
    FROM supplier su
   WHERE EXISTS (SELECT 1 FROM supplier_invoice i WHERE i.supplier_id = su.id)
      OR EXISTS (SELECT 1 FROM expense e WHERE e.supplier_id = su.id AND e.paid_from = 'CREDIT')
      OR EXISTS (SELECT 1 FROM opening_balance ob WHERE ob.kind = 'SUPPLIER' AND ob.supplier_id = su.id)
  UNION ALL
  -- 9. Received, not invoiced, by supplier: what was delivered (as loaded, at
  -- cost) against what their invoices have claimed.
  SELECT 'Received, not invoiced (2010)', su.name || ': delivered against invoiced',
         COALESCE((SELECT -SUM(amount) FROM gl WHERE code = '2010' AND supplier_id = su.id), 0),
         -- (810) at the supplier's price on the line: on a gain the movement
         -- carries the paid value spread over more litres.
         COALESCE((SELECT SUM(round(COALESCE(dl.loaded_litres, fm.litres) * COALESCE(dl.unit_cost, fm.unit_cost), 2))
                     FROM fuel_movement fm JOIN delivery_line dl ON dl.id = fm.delivery_line_id
                     JOIN delivery d ON d.id = dl.delivery_id
                    WHERE fm.kind = 'DELIVERY_IN' AND d.supplier_id = su.id AND fn_record_date(fm.site_id, fm.occurred_at, fm.shift_id) <= p_as_of), 0)
       - COALESCE((SELECT SUM(i.amount) FROM supplier_invoice i WHERE i.supplier_id = su.id AND fn_record_date(i.site_id, i.recorded_at) <= p_as_of), 0),
         NULL::numeric, fn_tenant_currency()
    FROM supplier su
   WHERE EXISTS (SELECT 1 FROM delivery d WHERE d.supplier_id = su.id)
  UNION ALL
  -- 10. Shop purchases received with no supplier named, waiting for an invoice.
  SELECT 'Received, not invoiced (2010)', 'shop purchases, no supplier named',
         COALESCE((SELECT -SUM(amount) FROM gl WHERE code = '2010' AND supplier_id IS NULL), 0), NULL::numeric,
         NULL::numeric, fn_tenant_currency()
$function$;

-- JIT compiles a query before running it, when the planner's guess at its
-- cost is high. Over a year, or as at each of 90 days, these two crossed that
-- line: 4 s compiling for every 0.1 s of work (the simulation's own checks of
-- the books took 17 s for three days). The API turns it off for its own
-- transactions; here it is off for every caller.
ALTER FUNCTION fn_daily_stock_loss(date, date) SET jit = off;
ALTER FUNCTION fn_gl_controls(date) SET jit = off;
