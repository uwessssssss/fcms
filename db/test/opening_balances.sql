-- =============================================================================
-- FCMS -- opening balances (migration 1010).   psql -d fcms -f db/test/opening_balances.sql
--
-- Run after the seeds (one_station, depot). Everything happens in a
-- transaction that is rolled back. Each step runs as the API runs it: as
-- fcms_app, with head office signed in.
--
--   1  a customer owed at go-live: the account, the statement, the ageing and
--      the books all show it, and the receivables control still agrees
--   2  a second opening for the same customer is refused
--   3  an opening dated after the account already moved is refused
--   4  an opening is never edited or deleted; a void takes it out of the
--      account and out of the books on the same date
--   5  a customer who paid ahead: more headroom, not less
--   6  a supplier owed at go-live: the balance and the payables control agree
--   7  fuel in a new tank: book stock and value at cost; a second opening, or
--      one with no cost, is refused
--   8  goods on a shelf: equity, not a payable to nobody (Cr 3000, not 2010)
--   9  the API role cannot post to the books by itself
-- =============================================================================
\set ON_ERROR_STOP 1
BEGIN;

-- Fixtures, as the owner: a customer and a supplier with no history, a tank
-- and an item with none.
INSERT INTO credit_customer (id, tenant_id, site_id, code, name, credit_limit, payment_terms_days, is_active)
VALUES ('0e000000-0000-4000-8000-0000000000c1', '0a000000-0000-4000-8000-000000000001',
        '0b000000-0000-4000-8000-000000000001', 'OB-C1', 'Opening customer', 5000000, 30, true),
       ('0e000000-0000-4000-8000-0000000000c2', '0a000000-0000-4000-8000-000000000001',
        '0b000000-0000-4000-8000-000000000001', 'OB-C2', 'Paid-ahead customer', 1000000, 30, true);
INSERT INTO supplier (id, tenant_id, code, name)
VALUES ('0e000000-0000-4000-8000-0000000000d1', '0a000000-0000-4000-8000-000000000001', 'OB-S1', 'Opening supplier');
INSERT INTO tank (id, tenant_id, site_id, product_id, code, nominal_litres, safe_fill, max_dip_mm)
SELECT '0e000000-0000-4000-8000-0000000000e1', tenant_id, site_id, product_id, 'OB-T9', nominal_litres, safe_fill, max_dip_mm
  FROM tank WHERE site_id = '0b000000-0000-4000-8000-000000000001' ORDER BY code LIMIT 1;
INSERT INTO dry_item (id, tenant_id, sku, name, category)
VALUES ('0e000000-0000-4000-8000-0000000000f1', '0a000000-0000-4000-8000-000000000001', 'OB-OIL', 'Opening oil 1L', 'LUBRICANT');

SELECT set_config('app.tenant_id', '0a000000-0000-4000-8000-000000000001', true),
       set_config('app.staff_id',  '10000000-0000-4000-8000-0000000000a1', true);   -- HO01
SET LOCAL ROLE fcms_app;

DO $$
DECLARE
  c1 uuid := '0e000000-0000-4000-8000-0000000000c1';
  c2 uuid := '0e000000-0000-4000-8000-0000000000c2';
  s1 uuid := '0e000000-0000-4000-8000-0000000000d1';
  stn uuid := '0b000000-0000-4000-8000-000000000001';
  -- Yesterday by the STATION's day, not the server's: an opening is booked at
  -- the end of its business day (06:00 Kampala, 03:00 UTC). current_date - 1
  -- put that end in the future whenever the test ran between midnight and
  -- 03:00 UTC, and book stock "now" read 0 (CI, 20 Dec 2026, 00:01 UTC).
  d date := fn_business_date('0b000000-0000-4000-8000-000000000001', now()) - 1;
  ob uuid; v numeric; v2 numeric; n int; k text;
BEGIN
  -- 1 ------------------------------------------------------------------------
  ob := fn_record_opening_balance('CUSTOMER', c1, NULL, d, 1250000, 'Old system debtors list, 30 Nov');
  SELECT balance INTO v FROM v_credit_ageing WHERE customer_id = c1;
  IF v IS DISTINCT FROM 1250000 THEN RAISE EXCEPTION 'FAIL 1: account balance %, expected 1250000', v; END IF;
  SELECT balance INTO v FROM v_credit_ageing_buckets WHERE customer_id = c1;
  IF v IS DISTINCT FROM 1250000 THEN RAISE EXCEPTION 'FAIL 1: ageing balance %, expected 1250000', v; END IF;
  SELECT kind, running_balance INTO k, v FROM v_credit_statement WHERE customer_id = c1 ORDER BY business_date, at LIMIT 1;
  IF k <> 'OPENING' OR v <> 1250000 THEN RAISE EXCEPTION 'FAIL 1: statement starts % %', k, v; END IF;
  SELECT subledger, ledger, difference INTO v, v2, n FROM fn_ar_reconciliation(current_date) WHERE customer_id = c1;
  IF v <> 1250000 OR v2 <> 1250000 THEN RAISE EXCEPTION 'FAIL 1: account % against the books %', v, v2; END IF;
  SELECT sum(l.amount) INTO v FROM gl_line l JOIN gl_journal j ON j.id = l.journal_id JOIN gl_account a ON a.id = l.account_id
   WHERE j.source = 'opening_balance' AND j.source_id = ob::text AND a.code = '3000';
  IF v IS DISTINCT FROM -1250000 THEN RAISE EXCEPTION 'FAIL 1: equity %, expected -1250000', v; END IF;
  SELECT posting_date - d INTO n FROM gl_journal WHERE source = 'opening_balance' AND source_id = ob::text;
  IF n <> 0 THEN RAISE EXCEPTION 'FAIL 1: posted % days from the opening date', n; END IF;
  RAISE NOTICE 'ok 1  a customer opening is on the account, the statement, the ageing and in the books, on its date';

  -- 2 ------------------------------------------------------------------------
  BEGIN
    PERFORM fn_record_opening_balance('CUSTOMER', c1, NULL, d, 5, 'again');
    RAISE EXCEPTION 'FAIL 2: a second opening was accepted';
  EXCEPTION WHEN unique_violation THEN RAISE NOTICE 'ok 2  a second opening for one customer is refused';
  END;

  -- 3 ------------------------------------------------------------------------
  BEGIN
    PERFORM fn_record_opening_balance('CUSTOMER',
      (SELECT customer_id FROM credit_payment ORDER BY received_at LIMIT 1), NULL, current_date - 1, 10, 'late');
    RAISE EXCEPTION 'FAIL 3: an opening after the account moved was accepted';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'OPENING_AFTER_ACTIVITY%' THEN RAISE; END IF;
    RAISE NOTICE 'ok 3  an opening dated after the account moved is refused';
  END;

  -- 4 ------------------------------------------------------------------------
  BEGIN
    UPDATE opening_balance SET amount = 1 WHERE id = ob;
    RAISE EXCEPTION 'FAIL 4: an opening was edited';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    DELETE FROM opening_balance WHERE id = ob;
    RAISE EXCEPTION 'FAIL 4: an opening was deleted';
  EXCEPTION WHEN check_violation OR insufficient_privilege THEN NULL;
  END;
  PERFORM fn_void_opening_balance(ob, 'Figure taken from the wrong month');
  SELECT balance INTO v FROM v_credit_ageing WHERE customer_id = c1;
  IF v <> 0 THEN RAISE EXCEPTION 'FAIL 4: balance % after the void', v; END IF;
  SELECT sum(l.amount), count(DISTINCT j.posting_date) INTO v, n
    FROM gl_line l JOIN gl_journal j ON j.id = l.journal_id JOIN gl_account a ON a.id = l.account_id
   WHERE j.source = 'opening_balance' AND j.source_id = ob::text AND a.code = '1100';
  IF v <> 0 OR n <> 1 THEN RAISE EXCEPTION 'FAIL 4: books hold % after the void, over % dates', v, n; END IF;
  ob := fn_record_opening_balance('CUSTOMER', c1, NULL, d, 1150000, 'Old system debtors list, corrected');
  SELECT difference INTO v FROM fn_ar_reconciliation(d) WHERE customer_id = c1;
  IF v <> 0 THEN RAISE EXCEPTION 'FAIL 4: account and books differ by % after re-recording', v; END IF;
  RAISE NOTICE 'ok 4  never edited or deleted; a void leaves nothing in the account or the books, and it can be recorded again';

  -- 5 ------------------------------------------------------------------------
  PERFORM fn_record_opening_balance('CUSTOMER', c2, NULL, d, -200000, 'Deposit held, old system');
  SELECT headroom, balance INTO v, v2 FROM fn_customer_headroom(c2);
  IF v <> 1200000 OR v2 <> -200000 THEN RAISE EXCEPTION 'FAIL 5: headroom % balance %', v, v2; END IF;
  SELECT unapplied_credit INTO v FROM v_credit_ageing_buckets WHERE customer_id = c2;
  IF v <> 200000 THEN RAISE EXCEPTION 'FAIL 5: unapplied credit %', v; END IF;
  RAISE NOTICE 'ok 5  a customer who paid ahead has more headroom';

  -- 6 ------------------------------------------------------------------------
  BEGIN
    PERFORM fn_record_opening_balance('SUPPLIER', s1, NULL, d, 9000000, 'Supplier statement 30 Nov');
    RAISE EXCEPTION 'FAIL 6: a supplier opening with no site was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  PERFORM fn_record_opening_balance('SUPPLIER', s1, stn, d, 9000000, 'Supplier statement 30 Nov');
  SELECT balance INTO v FROM v_supplier_balance WHERE supplier_id = s1 AND site_id = stn;
  IF v IS DISTINCT FROM 9000000 THEN RAISE EXCEPTION 'FAIL 6: supplier balance %', v; END IF;
  SELECT ledger, record INTO v, v2 FROM fn_gl_controls(current_date) WHERE control = 'Payables (2000)' AND detail LIKE 'Opening supplier%';
  IF v IS DISTINCT FROM 9000000 OR v2 IS DISTINCT FROM 9000000 THEN RAISE EXCEPTION 'FAIL 6: payables control books % record %', v, v2; END IF;
  RAISE NOTICE 'ok 6  a supplier opening is on the balance, and the payables control agrees';

  -- 7 ------------------------------------------------------------------------
  BEGIN
    PERFORM fn_record_opening_fuel('0e000000-0000-4000-8000-0000000000e1', 8000, 0, d);
    RAISE EXCEPTION 'FAIL 7: fuel with no cost was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  PERFORM fn_record_opening_fuel('0e000000-0000-4000-8000-0000000000e1', 8000, 4700, d);
  v := fn_book_stock('0e000000-0000-4000-8000-0000000000e1', now());
  IF v <> 8000 THEN RAISE EXCEPTION 'FAIL 7: book stock %', v; END IF;
  SELECT sum(l.amount) INTO v FROM gl_line l JOIN gl_account a ON a.id = l.account_id
   WHERE l.tank_id = '0e000000-0000-4000-8000-0000000000e1' AND a.code = '1200';
  IF v <> 37600000 THEN RAISE EXCEPTION 'FAIL 7: fuel valued %, expected 37600000', v; END IF;
  BEGIN
    PERFORM fn_record_opening_fuel('0e000000-0000-4000-8000-0000000000e1', 100, 4700, d);
    RAISE EXCEPTION 'FAIL 7: a second fuel opening was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 7  fuel opens once, at cost, in stock and in the books';

  -- 8 ------------------------------------------------------------------------
  PERFORM fn_record_opening_item(stn, '0e000000-0000-4000-8000-0000000000f1', 24, 18000, d);
  SELECT string_agg(a.code || ':' || l.amount, ' ' ORDER BY a.code) INTO k
    FROM gl_line l JOIN gl_journal j ON j.id = l.journal_id JOIN gl_account a ON a.id = l.account_id
   WHERE j.source = 'dry_movement' AND j.source_id = (SELECT max(id)::text FROM dry_movement WHERE item_id = '0e000000-0000-4000-8000-0000000000f1');
  IF k IS DISTINCT FROM '1210:432000.00 3000:-432000.00' THEN RAISE EXCEPTION 'FAIL 8: shop opening posted %', k; END IF;
  RAISE NOTICE 'ok 8  shop opening stock is equity, not a payable to nobody';

  -- 9 ------------------------------------------------------------------------
  BEGIN
    PERFORM fn_gl_post_opening_balance(ob);
    RAISE EXCEPTION 'FAIL 9: the API role posted to the books directly';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 9  the API role cannot post an opening to the books itself';
  END;

  -- The books still balance.
  SELECT difference INTO v FROM fn_gl_controls(current_date) WHERE control = 'Trial balance';
  IF v <> 0 THEN RAISE EXCEPTION 'FAIL: trial balance off by %', v; END IF;
  RAISE NOTICE 'OPENING BALANCES: ALL 9 PASSED';
END $$;

ROLLBACK;
