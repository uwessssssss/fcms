-- =============================================================================
-- FCMS -- card terminals and the banks they pay into (migration 1300).
--   psql -d fcms -f db/test/card_terminal_bank.sql
--
-- Run after the seeds. Everything is rolled back.
--
-- Kiboga takes cards on two PDQs: one from Stanbic, one from Equity. Each
-- bank pays its terminal's takings into an account at that bank.
--
--   1  only a card terminal names a bank, and only a bank account can be it
--   2  each account sees only its own terminals' takings; a terminal with no
--      bank named stays in 1030, in no account
--   3  Stanbic pays the day in full: the automatic match receives it, 1030 for
--      that terminal is empty, the statement line is matched, nothing is open
--   4  Equity pays the day less its charge: the automatic match leaves it
--   5  received by hand: the charge goes to bank charges (6100), the account
--      gets what arrived, 1030 is empty, the journal balances
--   6  takings are received once, and only into the account their terminal
--      pays into; a bank cannot pay more than the takings picked
--   7  a settlement's match is not undone on its own (it made a journal)
--   8  a supervisor cannot receive card takings
--   9  a voided shift's card takings are not open
--  10  two terminals paid in one credit: received together
-- =============================================================================
\set ON_ERROR_STOP 1
BEGIN;
SELECT set_config('app.staff_id', '10000000-0000-4000-8000-000000000004', true);   -- Joseph, accountant at Kiboga

DO $$
DECLARE
  t uuid := '0a000000-0000-4000-8000-000000000001';
  kib uuid := '0b000000-0000-4000-8000-000000000001';
  acct uuid := '10000000-0000-4000-8000-000000000004';
  stanbic uuid; equity uuid; wallet uuid;
  pdq_s uuid; pdq_e uuid; pdq_x uuid; momo uuid;
  d date := current_date - 3;
  j uuid; sl_s uuid; sl_e uuid; sl_more uuid; sl_two uuid; n int; v numeric; s_id uuid; m uuid;
  ids bigint[]; ok boolean;
  bal_1030 numeric;
BEGIN
  INSERT INTO money_account (tenant_id, site_id, kind, name, institution, account_ref)
  VALUES (t, kib, 'BANK', 'Stanbic Kiboga card', 'Stanbic Bank', '9030001') RETURNING id INTO stanbic;
  INSERT INTO money_account (tenant_id, site_id, kind, name, institution, account_ref)
  VALUES (t, kib, 'BANK', 'Equity Kiboga card', 'Equity Bank', '1180002') RETURNING id INTO equity;
  SELECT id INTO momo FROM payment_channel WHERE site_id = kib AND code = 'MTN_MOMO';
  INSERT INTO money_account (tenant_id, site_id, kind, name, institution, channel_id)
  VALUES (t, kib, 'MOBILE_MONEY', 'MTN test wallet', 'MTN', momo) RETURNING id INTO wallet;

  SELECT id INTO pdq_s FROM payment_channel WHERE site_id = kib AND code = 'VISA_MC';
  INSERT INTO payment_channel (tenant_id, site_id, code, name, kind, till_number)
  VALUES (t, kib, 'EQUITY_PDQ', 'Equity PDQ', 'CARD', '77120') RETURNING id INTO pdq_e;
  INSERT INTO payment_channel (tenant_id, site_id, code, name, kind, till_number)
  VALUES (t, kib, 'DFCU_PDQ', 'DFCU PDQ', 'CARD', NULL) RETURNING id INTO pdq_x;

  -- 1
  BEGIN
    UPDATE payment_channel SET money_account_id = wallet WHERE id = pdq_s;
    RAISE EXCEPTION 'FAIL 1: a card terminal paid into a wallet';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'NOT_A_BANK_ACCOUNT%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE payment_channel SET money_account_id = stanbic WHERE id = momo;
    RAISE EXCEPTION 'FAIL 1: a mobile-money till named a bank account';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE payment_channel SET money_account_id = stanbic WHERE id = pdq_s;
  UPDATE payment_channel SET money_account_id = equity WHERE id = pdq_e;
  RAISE NOTICE 'ok 1  a card terminal pays into a bank account; a wallet or a MoMo till is refused';

  -- The takings, as a shift close books them: card to 1030, per terminal.
  -- Stanbic: two shifts on day d (60,000 and 40,000). Equity: 70,000. DFCU: 5,000.
  PERFORM fn_gl_post(t, kib, 'test_shift', 'card-1', (d + time '14:00') AT TIME ZONE 'Africa/Kampala', 'Day shift',
    jsonb_build_array(jsonb_build_object('code', '1030', 'amount', 35000, 'channel_id', pdq_s),
                      jsonb_build_object('code', '1030', 'amount', 25000, 'channel_id', pdq_s),
                      jsonb_build_object('code', '1030', 'amount', 70000, 'channel_id', pdq_e),
                      jsonb_build_object('code', '1030', 'amount', 5000, 'channel_id', pdq_x),
                      jsonb_build_object('code', '4000', 'amount', -135000)));
  PERFORM fn_gl_post(t, kib, 'test_shift', 'card-2', (d + time '22:00') AT TIME ZONE 'Africa/Kampala', 'Night shift',
    jsonb_build_array(jsonb_build_object('code', '1030', 'amount', 40000, 'channel_id', pdq_s),
                      jsonb_build_object('code', '4000', 'amount', -40000)));

  -- 2
  SELECT count(*), SUM(amount) INTO n, v FROM fn_card_takings_open(stanbic);
  IF n <> 2 OR v <> 100000 OR EXISTS (SELECT 1 FROM fn_card_takings_open(stanbic) WHERE channel_id <> pdq_s) THEN
    RAISE EXCEPTION 'FAIL 2: Stanbic sees % rows, %', n, v;
  END IF;
  SELECT SUM(amount) INTO v FROM fn_card_takings_open(equity);
  IF v <> 70000 THEN RAISE EXCEPTION 'FAIL 2: Equity sees %', v; END IF;
  IF EXISTS (SELECT 1 FROM money_account ma CROSS JOIN LATERAL fn_card_takings_open(ma.id) o WHERE o.channel_id = pdq_x) THEN
    RAISE EXCEPTION 'FAIL 2: a terminal with no bank showed under an account';
  END IF;
  RAISE NOTICE 'ok 2  each account sees its own terminals'' takings; DFCU (no bank named) is in none';

  -- The statements, the day after.
  INSERT INTO bank_statement (tenant_id, money_account_id, period_from, period_to, imported_by)
  VALUES (t, stanbic, d, d + 1, acct) RETURNING id INTO j;
  INSERT INTO bank_statement_line (tenant_id, statement_id, money_account_id, txn_date, description, reference, amount, line_no)
  VALUES (t, j, stanbic, d + 1, 'POS SETTLEMENT MERCHANT', 'VISA_MC ' || d, 100000, 1) RETURNING id INTO sl_s;
  INSERT INTO bank_statement (tenant_id, money_account_id, period_from, period_to, imported_by)
  VALUES (t, equity, d, d + 1, acct) RETURNING id INTO j;
  INSERT INTO bank_statement_line (tenant_id, statement_id, money_account_id, txn_date, description, reference, amount, line_no)
  VALUES (t, j, equity, d + 1, 'CARD SETTLEMENT 77120', '', 69300, 1) RETURNING id INTO sl_e;

  -- 3
  n := fn_bank_auto_match(stanbic, acct);
  SELECT COALESCE(SUM(l.amount), 0) INTO bal_1030 FROM gl_line l JOIN gl_account a ON a.id = l.account_id
   WHERE a.tenant_id = t AND a.code = '1030' AND l.channel_id = pdq_s;
  SELECT * INTO s_id FROM (SELECT id FROM card_settlement WHERE money_account_id = stanbic) x;
  IF n < 1 OR bal_1030 <> 0 OR sl_s NOT IN (SELECT line_id FROM v_bank_matched_statement)
     OR (SELECT fee FROM card_settlement WHERE id = s_id) <> 0
     OR (SELECT kind FROM card_settlement WHERE id = s_id) <> 'AUTO'
     OR EXISTS (SELECT 1 FROM fn_card_takings_open(stanbic))
     OR (SELECT unmatched_statement + unmatched_book FROM fn_bank_reconciliation(stanbic, d + 1)) <> 0
     OR (SELECT book_balance FROM fn_bank_reconciliation(stanbic, d + 1)) <> 100000 THEN
    RAISE EXCEPTION 'FAIL 3: matched %, 1030 left %, settlement %', n, bal_1030, s_id;
  END IF;
  RAISE NOTICE 'ok 3  Stanbic paid the day in full: received automatically, 1030 empty, the account reconciles';

  -- 4
  n := fn_bank_auto_match(equity, acct);
  IF n <> 0 OR sl_e IN (SELECT line_id FROM v_bank_matched_statement)
     OR (SELECT SUM(amount) FROM fn_card_takings_open(equity)) <> 70000 THEN
    RAISE EXCEPTION 'FAIL 4: a credit less a charge was matched automatically (%)', n;
  END IF;
  RAISE NOTICE 'ok 4  Equity paid less its charge: left for a person, not matched automatically';

  -- 5
  SELECT array_agg(x) INTO ids FROM fn_card_takings_open(equity) o CROSS JOIN LATERAL unnest(o.gl_line_ids) x;
  s_id := fn_card_settle(equity, ARRAY[sl_e], ids, acct, 'Equity PDQ, less 1% charge');
  SELECT journal_id INTO j FROM card_settlement WHERE id = s_id;
  IF (SELECT fee FROM card_settlement WHERE id = s_id) <> 700
     OR (SELECT SUM(l.amount) FROM gl_line l JOIN gl_account a ON a.id = l.account_id WHERE l.journal_id = j AND a.code = '6100') <> 700
     OR (SELECT SUM(l.amount) FROM gl_line l JOIN gl_account a ON a.id = l.account_id WHERE l.journal_id = j AND a.code = '1010' AND l.money_account_id = equity) <> 69300
     OR (SELECT SUM(l.amount) FROM gl_line l JOIN gl_account a ON a.id = l.account_id WHERE l.journal_id = j AND a.code = '1030' AND l.channel_id = pdq_e) <> -70000
     OR (SELECT SUM(amount) FROM gl_line WHERE journal_id = j) <> 0
     OR (SELECT COALESCE(SUM(l.amount), 0) FROM gl_line l JOIN gl_account a ON a.id = l.account_id
          WHERE a.tenant_id = t AND a.code = '1030' AND l.channel_id = pdq_e) <> 0
     OR sl_e NOT IN (SELECT line_id FROM v_bank_matched_statement)
     OR (SELECT unmatched_statement + unmatched_book FROM fn_bank_reconciliation(equity, d + 1)) <> 0 THEN
    RAISE EXCEPTION 'FAIL 5: settlement % did not post as expected', s_id;
  END IF;
  RAISE NOTICE 'ok 5  received by hand: 69,300 to Equity, 700 to bank charges, 1030 empty, the journal balances';

  -- 6
  INSERT INTO bank_statement_line (tenant_id, statement_id, money_account_id, txn_date, description, reference, amount, line_no)
  SELECT t, s.id, equity, d + 2, 'CARD SETTLEMENT AGAIN', '', 69300, 2 FROM bank_statement s WHERE s.money_account_id = equity
  RETURNING id INTO sl_more;
  BEGIN
    PERFORM fn_card_settle(equity, ARRAY[sl_more], ids, acct);
    RAISE EXCEPTION 'FAIL 6: the same takings were received twice';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'NOT_OPEN_TAKINGS%' THEN RAISE; END IF;
  END;
  PERFORM fn_gl_post(t, kib, 'test_shift', 'card-3', (d + time '15:00') AT TIME ZONE 'Africa/Kampala' + interval '1 day', 'Next day',
    jsonb_build_array(jsonb_build_object('code', '1030', 'amount', 50000, 'channel_id', pdq_s),
                      jsonb_build_object('code', '1030', 'amount', 20000, 'channel_id', pdq_e),
                      jsonb_build_object('code', '4000', 'amount', -70000)));
  SELECT array_agg(x) INTO ids FROM fn_card_takings_open(stanbic) o CROSS JOIN LATERAL unnest(o.gl_line_ids) x;
  BEGIN
    PERFORM fn_card_settle(equity, ARRAY[sl_more], ids, acct);
    RAISE EXCEPTION 'FAIL 6: Stanbic takings were received into Equity';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'NOT_OPEN_TAKINGS%' THEN RAISE; END IF;
  END;
  SELECT array_agg(x) INTO ids FROM fn_card_takings_open(equity) o CROSS JOIN LATERAL unnest(o.gl_line_ids) x;
  BEGIN
    PERFORM fn_card_settle(equity, ARRAY[sl_more], ids, acct);   -- 69,300 in, 20,000 of takings
    RAISE EXCEPTION 'FAIL 6: the bank paid more than the takings and it was accepted';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'BANK_PAID_MORE%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'ok 6  takings are received once, into their own terminal''s account, and never for more than they were';

  -- 7
  SELECT bank_match_id INTO m FROM card_settlement WHERE id = s_id;
  BEGIN
    PERFORM fn_bank_unmatch(m, acct);
    RAISE EXCEPTION 'FAIL 7: a settlement''s match was undone on its own';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'MATCH_MADE_A_JOURNAL%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'ok 7  a settlement''s match is not undone on its own: it made a journal';

  -- 8
  PERFORM set_config('app.staff_id', '10000000-0000-4000-8000-000000000002', true);   -- Grace, supervisor
  BEGIN
    PERFORM fn_card_settle(equity, ARRAY[sl_more], ids, '10000000-0000-4000-8000-000000000002');
    RAISE EXCEPTION 'FAIL 8: a supervisor received card takings';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- Matching run by her takes no card takings either (and does not fail).
  n := fn_bank_auto_match(equity, '10000000-0000-4000-8000-000000000002');
  IF EXISTS (SELECT 1 FROM card_settlement WHERE settled_by = '10000000-0000-4000-8000-000000000002') THEN
    RAISE EXCEPTION 'FAIL 8: the automatic match received card takings for a supervisor';
  END IF;
  PERFORM set_config('app.staff_id', acct::text, true);
  RAISE NOTICE 'ok 8  a supervisor cannot receive card takings';

  -- 9: a shift voided after close: its journal reversed. Its takings are not open.
  SELECT id INTO j FROM gl_journal WHERE source = 'test_shift' AND source_id = 'card-3';
  PERFORM fn_gl_reverse_internal(j, 'shift voided', acct);
  IF EXISTS (SELECT 1 FROM fn_card_takings_open(stanbic)) OR EXISTS (SELECT 1 FROM fn_card_takings_open(equity)) THEN
    RAISE EXCEPTION 'FAIL 9: a voided shift''s card takings are still open';
  END IF;
  RAISE NOTICE 'ok 9  a voided shift''s card takings are not open';

  -- 10: a bank that pays two terminals in one credit. Both on Stanbic.
  UPDATE payment_channel SET money_account_id = stanbic WHERE id = pdq_e;
  PERFORM fn_gl_post(t, kib, 'test_shift', 'card-4', (d + time '16:00') AT TIME ZONE 'Africa/Kampala' + interval '2 days', 'Two terminals',
    jsonb_build_array(jsonb_build_object('code', '1030', 'amount', 12000, 'channel_id', pdq_s),
                      jsonb_build_object('code', '1030', 'amount', 8000, 'channel_id', pdq_e),
                      jsonb_build_object('code', '4000', 'amount', -20000)));
  INSERT INTO bank_statement_line (tenant_id, statement_id, money_account_id, txn_date, description, reference, amount, line_no)
  SELECT t, s.id, stanbic, d + 3, 'POS SETTLEMENT MERCHANT', '', 20000, 2 FROM bank_statement s WHERE s.money_account_id = stanbic
  RETURNING id INTO sl_two;
  n := fn_bank_auto_match(stanbic, acct);
  IF n <> 1 OR sl_two NOT IN (SELECT line_id FROM v_bank_matched_statement) OR EXISTS (SELECT 1 FROM fn_card_takings_open(stanbic))
     OR (SELECT count(DISTINCT l.channel_id) FROM gl_line l JOIN gl_account a ON a.id = l.account_id
          WHERE l.journal_id = (SELECT journal_id FROM card_settlement WHERE money_account_id = stanbic
                                 ORDER BY settled_at DESC, takings LIMIT 1)
            AND a.code = '1030' AND l.amount < 0) <> 2 THEN
    RAISE EXCEPTION 'FAIL 10: two terminals in one credit were not received together (%)', n;
  END IF;
  RAISE NOTICE 'ok 10 two terminals paid in one credit: received together';
END $$;

ROLLBACK;
