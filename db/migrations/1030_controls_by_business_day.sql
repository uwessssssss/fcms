-- =============================================================================
-- 1030  The controls count a day as the books do: by each site's business day.
--
-- Found replaying Kiboga station's real October workbook: as at 31 October,
-- fuel stock was "off" by 1,300 L of PMS, 776 L of AGO and 310.5 L of BIK, and
-- staff shortages by 562.80. As at 1 November every control agreed. The
-- ledger dates an entry by its shift's business date (or its site's business
-- day), but fn_gl_controls compared the records against one clock cut,
-- midnight in Kampala. A shift that closes after midnight is in the books for
-- the 31st and outside the cut; the station's night shift for the 31st
-- closes at 06:00 on the 1st, its closing dip and shortage stamped the 1st.
-- As at any day, that day's last shift showed as a difference -- on the day
-- a month is closed, the day the controls matter.
--
-- Every record is now dated as the ledger dates it (fn_gl_post): by its
-- shift's business date if it was made in a shift, else by its site's
-- business day, else the calendar date in Kampala.
-- =============================================================================

-- A record made in a shift belongs to that shift's business day, whatever
-- the clock read: a night shift for the 31st closes at 06:00 on the 1st, and
-- its closing dip, shortage and cash are the 31st's -- as the ledger files them.
CREATE OR REPLACE FUNCTION fn_record_date(p_site uuid, p_at timestamptz, p_shift uuid DEFAULT NULL)
RETURNS date LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    (SELECT sh.business_date FROM shift sh WHERE sh.id = p_shift),
    CASE WHEN p_site IS NULL THEN (p_at AT TIME ZONE 'Africa/Kampala')::date
         ELSE fn_business_date(p_site, p_at) END)
$$;
CREATE OR REPLACE FUNCTION fn_gl_controls(p_as_of date)
 RETURNS TABLE(control text, detail text, ledger numeric, record numeric, difference numeric, unit text)
 LANGUAGE sql
 STABLE
AS $function$
  WITH gl AS (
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

-- ---------------------------------------------------------------------------
-- The bank and wallet reconciliation as at a past day.
--
-- The same replay showed Mobile money (1020) "off" as at every past day of
-- the 90-day demo, yet nil as at today. A match was counted as reconciled as
-- soon as it existed, even when one side of it is dated after the day asked
-- about: a wallet payment on the 13th, in the books with its shift's close
-- on the morning of the 14th, was as at the 13th neither in the books nor an
-- open item, and the balance simply did not add up.
--
-- Now, as at a day, a match counts only if every line in it is dated on or
-- before that day; the rest of its lines to that day are open items, in
-- transit or not yet in the books, and the arithmetic includes them. Only a
-- line matched to nothing at all is counted as missing (unmatched_book,
-- unmatched_statement, stale_book): a payment the books took up the next
-- morning is timing, and it is explained. As at today nothing changes: no
-- match can hold a line dated after today.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_bank_reconciliation(p_account uuid, p_as_of date)
RETURNS TABLE(statement_balance numeric, statement_date date, in_transit numeric, not_presented numeric,
              statement_only numeric, book_balance numeric, difference numeric,
              unmatched_book integer, unmatched_statement integer, stale_book integer)
LANGUAGE sql STABLE AS $$
  WITH allbook AS (SELECT * FROM fn_money_account_book(p_account)),
  book AS (SELECT * FROM allbook WHERE on_date <= p_as_of),
  stmt AS (SELECT * FROM bank_statement_line WHERE money_account_id = p_account AND txn_date <= p_as_of),
  -- Matches whole as at the day: every line of them dated by then.
  whole AS (
    SELECT m.id FROM bank_match m
     WHERE m.money_account_id = p_account AND m.undone_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM bank_match_book mb JOIN allbook b ON b.gl_line_id = mb.gl_line_id
                        WHERE mb.match_id = m.id AND b.on_date > p_as_of)
       AND NOT EXISTS (SELECT 1 FROM bank_match_statement ms JOIN bank_statement_line s ON s.id = ms.line_id
                        WHERE ms.match_id = m.id AND s.txn_date > p_as_of)),
  ub AS (SELECT * FROM book WHERE gl_line_id NOT IN
           (SELECT mb.gl_line_id FROM bank_match_book mb WHERE mb.match_id IN (SELECT id FROM whole))),
  us AS (SELECT * FROM stmt WHERE id NOT IN
           (SELECT ms.line_id FROM bank_match_statement ms WHERE ms.match_id IN (SELECT id FROM whole))),
  -- Open as at the day and matched to nothing, even later: missing.
  ub_lost AS (SELECT * FROM ub WHERE gl_line_id NOT IN (SELECT gl_line_id FROM v_bank_matched_book)),
  us_lost AS (SELECT * FROM us WHERE id NOT IN (SELECT line_id FROM v_bank_matched_statement)),
  sb AS (
    -- The statement's own running balance on its last line to the date, else
    -- the sum of its lines (a statement without a balance column).
    SELECT COALESCE(
      (SELECT balance FROM stmt WHERE balance IS NOT NULL ORDER BY txn_date DESC, line_no DESC LIMIT 1),
      (SELECT SUM(amount) FROM stmt), 0) AS v,
      (SELECT max(txn_date) FROM stmt) AS d)
  SELECT sb.v, sb.d,
         COALESCE((SELECT SUM(amount) FROM ub WHERE amount > 0), 0),
         COALESCE((SELECT -SUM(amount) FROM ub WHERE amount < 0), 0),
         COALESCE((SELECT SUM(amount) FROM us), 0),
         COALESCE((SELECT SUM(amount) FROM book), 0),
         sb.v + COALESCE((SELECT SUM(amount) FROM ub), 0) - COALESCE((SELECT SUM(amount) FROM us), 0)
           - COALESCE((SELECT SUM(amount) FROM book), 0),
         (SELECT count(*)::int FROM ub_lost), (SELECT count(*)::int FROM us_lost),
         -- In the books, and still not on a statement that runs 5 days past it:
         -- not in transit any more -- missing.
         (SELECT count(*)::int FROM ub_lost WHERE ub_lost.on_date < sb.d - 5)
    FROM sb
$$;
