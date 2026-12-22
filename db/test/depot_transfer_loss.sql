-- =============================================================================
-- 1250: a depot to station transfer records what arrived. Less than was sent
-- needs a reason and posts to transit losses (5110); the depot goes down by
-- what left, the station up by what arrived, in transit (2200) nets to nil.
-- And the depot closes every 24 hours: an overdue depot sends nothing.
-- Run AFTER the seeds (one_station, depot). Rolls back.
-- =============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
BEGIN;
SET LOCAL ROLE fcms_app;   -- the app's own login: proves the ledger postings work for it
SELECT set_config('app.tenant_id', '0a000000-0000-4000-8000-000000000001', true) \gset
DO $$
DECLARE
  c_dsup uuid := '10000000-0000-4000-8000-0000000000d2';
  v_d uuid := (SELECT id FROM tank WHERE code = 'D2-AGO');
  v_t uuid := (SELECT id FROM tank WHERE code = 'T2-AGO');
  v_dep uuid := (SELECT site_id FROM tank WHERE code = 'D2-AGO');
  d0 numeric; t0 numeric; v_id uuid; v_cost numeric; v_5110 numeric; v_2200 numeric; v_shift uuid;
BEGIN
  PERFORM set_config('app.staff_id', c_dsup::text, true);
  d0 := fn_book_stock(v_d); t0 := fn_book_stock(v_t);
  BEGIN
    PERFORM fn_transfer_stock('TR-LOSS-1', v_d, v_t, 3000, c_dsup, 'UBA 1', now(), 2980, NULL);
    RAISE EXCEPTION 'XFER 1: 20 L lost on the way with no reason was accepted';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'TRANSFER_LOSS_NEEDS_REASON%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'ok 1: a loss on the way needs a reason';

  v_id := fn_transfer_stock('TR-LOSS-1', v_d, v_t, 3000, c_dsup, 'UBA 1', now(), 2980, 'Leaking valve on the truck');
  SELECT unit_cost INTO v_cost FROM stock_transfer WHERE id = v_id;
  IF fn_book_stock(v_d) <> d0 - 3000 OR fn_book_stock(v_t) <> t0 + 2980 THEN
    RAISE EXCEPTION 'XFER 2: depot % -> %, station % -> %', d0, fn_book_stock(v_d), t0, fn_book_stock(v_t);
  END IF;
  RAISE NOTICE 'ok 2: the depot went down 3,000 L, the station up 2,980 L';

  SELECT COALESCE(SUM(l.amount), 0) INTO v_5110 FROM gl_line l JOIN gl_account a ON a.id = l.account_id JOIN gl_journal j ON j.id = l.journal_id
   WHERE a.code = '5110' AND j.source = 'stock_transfer_loss' AND j.source_id = v_id::text;
  IF v_5110 <> round(20 * v_cost, 2) THEN RAISE EXCEPTION 'XFER 3: transit loss % against %', v_5110, round(20 * v_cost, 2); END IF;
  SELECT COALESCE(SUM(l.amount), 0) INTO v_2200 FROM gl_line l JOIN gl_account a ON a.id = l.account_id JOIN gl_journal j ON j.id = l.journal_id
   WHERE a.code = '2200' AND ((j.source = 'stock_transfer_loss' AND j.source_id = v_id::text)
      OR (j.source = 'fuel_movement' AND j.source_id IN (SELECT id::text FROM fuel_movement WHERE stock_transfer_id = v_id)));
  IF v_2200 <> 0 THEN RAISE EXCEPTION 'XFER 4: in transit left % for this transfer', v_2200; END IF;
  RAISE NOTICE 'ok 3: 20 L at cost (%) in transit losses (5110); in transit (2200) nets to nil', v_5110;

  -- An overdue depot: its shift opened 25 hours ago.
  SELECT id INTO v_shift FROM shift WHERE site_id = v_dep AND state IN ('OPEN', 'COUNTING') LIMIT 1;
  IF v_shift IS NULL THEN
    INSERT INTO shift (tenant_id, site_id, business_date, label, state, opened_by, opened_at)
    VALUES ('0a000000-0000-4000-8000-000000000001', v_dep, current_date - 1, 'DAY', 'OPEN', c_dsup, now() - interval '25 hours')
    RETURNING id INTO v_shift;
  ELSE
    UPDATE shift SET opened_at = now() - interval '25 hours' WHERE id = v_shift;
  END IF;
  BEGIN
    PERFORM fn_transfer_stock('TR-LATE-1', v_d, v_t, 100, c_dsup, 'UBA 1', now());
    RAISE EXCEPTION 'XFER 5: an overdue depot sent a transfer';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'DEPOT_SHIFT_OVERDUE%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'ok 4: a depot shift open more than 24 hours stops transfers until it closes';
END $$;
ROLLBACK;
