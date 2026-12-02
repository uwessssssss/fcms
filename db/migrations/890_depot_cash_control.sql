-- =============================================================================
-- FCMS v2 -- 890_depot_cash_control.sql
--
-- The books' control on cash in hand (fn_gl_controls, 6) counted cash taken
-- from the forecourt's cash-ups alone. A depot load paid in cash is posted to
-- cash in hand (1000) by fn_gl_post_bulk_sale, so a depot that banked its cash
-- showed the whole banking as a gap: billions off on the controls page, on a
-- depot whose cash was all accounted for. Found when the demo began trading
-- the depot. Only control 6 changes.
-- =============================================================================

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
         -- (890) A depot load paid in cash is cash taken, as a forecourt sale is.
       + COALESCE((SELECT SUM(bs.amount) FROM bulk_sale bs, cut
                    WHERE bs.site_id = s.id AND bs.payment_terms = 'CASH' AND bs.loaded_at < cut.t), 0)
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
         -- (810) at the supplier's price on the line: on a gain the movement
         -- carries the paid value spread over more litres.
         COALESCE((SELECT SUM(round(COALESCE(dl.loaded_litres, fm.litres) * COALESCE(dl.unit_cost, fm.unit_cost), 2))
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
