-- =============================================================================
-- FCMS -- switching a company off, and undoing a bank match (migration 1040).
--   psql -d fcms -f db/test/switch_off_and_unmatch.sql
--
-- Run after the seeds. Everything is rolled back.
--
--   1  the administrator switches a company off: a reason is required, its
--      sessions end at once, nobody signs in, its records stay
--   2  the administrator cannot switch off their own company
--   3  switched on again, its people sign in again
--   4  head office of a company cannot switch any company off
--   5  a match is undone: both sides are open again
--   6  a match that posted a journal is not undone (the journal would stay)
--   7  a match cannot be undone twice
-- =============================================================================
\set ON_ERROR_STOP 1
BEGIN;
SELECT set_config('app.staff_id', (SELECT id::text FROM staff WHERE role = 'SYSTEM_ADMIN' AND is_active ORDER BY employee_no LIMIT 1), true);

DO $$
DECLARE
  c2 uuid; code text; n int; ho uuid; sess uuid; rows_before int; rows_after int;
  acct uuid; bl bigint; sl uuid; m uuid; tenant uuid;
BEGIN
  SELECT company_id INTO c2 FROM fn_platform_create_company(
    'Leaving Fuels Ltd', NULL, NULL, NULL, 'UG', 'UGX', 'Africa/Kampala',
    'Leaving head office', NULL, 'HO01', 'Leaving Head', NULL);
  SELECT sign_in_code INTO code FROM tenant WHERE id = c2;
  PERFORM fn_platform_first_password(c2, crypt('Leaving-1-pass!', gen_salt('bf', 4)));
  SELECT id INTO ho FROM staff WHERE tenant_id = c2 AND employee_no = 'HO01';
  INSERT INTO staff_session (tenant_id, staff_id, expires_at) VALUES (c2, ho, now() + interval '8 hours') RETURNING id INTO sess;
  SELECT count(*) INTO rows_before FROM staff WHERE tenant_id = c2;

  -- 1
  BEGIN
    PERFORM fn_platform_set_company_active(c2, false, '');
    RAISE EXCEPTION 'FAIL 1: switched off with no reason';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  SELECT sessions_ended INTO n FROM fn_platform_set_company_active(c2, false, 'Stopped paying');
  SELECT count(*) INTO rows_after FROM staff WHERE tenant_id = c2;
  IF n <> 1 OR fn_session_is_live(sess) OR (SELECT count(*) FROM fn_auth_lookup('HO01', code)) <> 0
     OR rows_after <> rows_before OR (SELECT deactivation_reason FROM tenant WHERE id = c2) <> 'Stopped paying' THEN
    RAISE EXCEPTION 'FAIL 1: sessions ended %, live %, records % -> %', n, fn_session_is_live(sess), rows_before, rows_after;
  END IF;
  RAISE NOTICE 'ok 1  switched off with a reason: its session ended, nobody signs in, its records stay';

  -- 2
  BEGIN
    PERFORM fn_platform_set_company_active((SELECT tenant_id FROM staff WHERE id = current_setting('app.staff_id')::uuid), false, 'test');
    RAISE EXCEPTION 'FAIL 2: the administrator switched off their own company';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'OWN_COMPANY%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'ok 2  the administrator cannot switch off their own company';

  -- 3
  PERFORM fn_platform_set_company_active(c2, true, NULL);
  IF (SELECT count(*) FROM fn_auth_lookup('HO01', code)) <> 1 OR (SELECT deactivated_at FROM tenant WHERE id = c2) IS NOT NULL THEN
    RAISE EXCEPTION 'FAIL 3: not back on';
  END IF;
  RAISE NOTICE 'ok 3  switched on again, its people sign in';

  -- 4
  PERFORM set_config('app.staff_id', '10000000-0000-4000-8000-0000000000a1', true);   -- a company's head office
  BEGIN
    PERFORM fn_platform_set_company_active(c2, false, 'not mine to do');
    RAISE EXCEPTION 'FAIL 4: head office switched a company off';
  EXCEPTION WHEN check_violation OR insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 4  only the administrator switches companies off';

  -- 5: a hand-made match on the first company's bank account
  SELECT tenant_id INTO tenant FROM staff WHERE id = '10000000-0000-4000-8000-0000000000a1';
  SELECT ma.id INTO acct FROM money_account ma WHERE ma.tenant_id = tenant AND ma.kind = 'BANK' ORDER BY ma.is_default DESC LIMIT 1;
  IF acct IS NULL THEN
    -- The seed books bank lines with no account named; a default bank
    -- account holds them (fn_money_account_book).
    INSERT INTO money_account (tenant_id, kind, name, institution, is_default)
    VALUES (tenant, 'BANK', 'Test bank', 'Test', true) RETURNING id INTO acct;
  END IF;
  IF acct IS NULL THEN
    RAISE EXCEPTION 'FAIL 5: no bank account to test with';
  ELSE
    SELECT b.gl_line_id INTO bl FROM fn_money_account_book(acct) b
     WHERE b.gl_line_id NOT IN (SELECT gl_line_id FROM v_bank_matched_book) ORDER BY b.on_date LIMIT 1;
    IF bl IS NULL THEN
      RAISE EXCEPTION 'FAIL 5: nothing in this bank account''s books to match';
    ELSE
      INSERT INTO bank_statement (tenant_id, money_account_id, period_from, period_to, source_name, imported_by)
      VALUES (tenant, acct, current_date, current_date, 'test', '10000000-0000-4000-8000-0000000000a1')
      RETURNING id INTO m;
      INSERT INTO bank_statement_line (tenant_id, statement_id, money_account_id, txn_date, description, amount, line_no)
      SELECT tenant, m, acct, current_date, 'test line', (SELECT amount FROM gl_line WHERE id = bl), 1
      RETURNING id INTO sl;
      INSERT INTO bank_match (tenant_id, money_account_id, kind) VALUES (tenant, acct, 'MANUAL') RETURNING id INTO m;
      INSERT INTO bank_match_book VALUES (m, bl, tenant);
      INSERT INTO bank_match_statement VALUES (m, sl, tenant);
      PERFORM fn_bank_unmatch(m, '10000000-0000-4000-8000-0000000000a1');
      IF bl IN (SELECT gl_line_id FROM v_bank_matched_book) OR sl IN (SELECT line_id FROM v_bank_matched_statement) THEN
        RAISE EXCEPTION 'FAIL 5: still matched after undo';
      END IF;
      RAISE NOTICE 'ok 5  a match undone: both sides open again';

      -- 7
      BEGIN
        PERFORM fn_bank_unmatch(m, '10000000-0000-4000-8000-0000000000a1');
        RAISE EXCEPTION 'FAIL 7: undone twice';
      EXCEPTION WHEN no_data_found THEN NULL;
      END;
      RAISE NOTICE 'ok 7  a match cannot be undone twice';

      -- 6
      UPDATE bank_match SET kind = 'POSTED', undone_at = NULL, undone_by = NULL WHERE id = m;
      BEGIN
        PERFORM fn_bank_unmatch(m, '10000000-0000-4000-8000-0000000000a1');
        RAISE EXCEPTION 'FAIL 6: a posting match was undone';
      EXCEPTION WHEN check_violation THEN
        IF SQLERRM NOT LIKE 'MATCH_MADE_A_JOURNAL%' THEN RAISE; END IF;
      END;
      RAISE NOTICE 'ok 6  a match that posted a journal is not undone';
    END IF;
  END IF;

  RAISE NOTICE 'SWITCH OFF AND UNMATCH: ALL PASSED';
END $$;

ROLLBACK;
