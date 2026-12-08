-- =============================================================================
-- FCMS -- two companies on one server (migration 1020).
--   psql -d fcms -f db/test/two_companies.sql
--
-- Run after the seeds. Everything is rolled back.
--
--   1  a new company gets its own sign-in code, different from the first
--   2  both companies have an HO01; without a company, sign-in cannot tell
--      them apart (two rows) and the server says the company is needed
--   3  with the company's code, sign-in finds exactly that company's person
--   4  a wrong code finds nobody
--   5  the two-argument password reset refuses on a two-company server
--   6  the company-scoped reset sets one company's HO01 and not the other's
--   7  'ALL' resets one company's operators, none of the other's
--   8  a switched-off company cannot be signed into, and stops counting
--   9  head office gives a supervisor a temporary password, to change at
--      first sign-in
--  10  a supervisor may not give a manager one (could not appoint them)
--  11  head office of one company cannot reach a person of the other
--  12  the administrator gives a new company's head office its first
--      password; nobody else can
-- =============================================================================
\set ON_ERROR_STOP 1
BEGIN;

-- The administrator creates companies (fn_platform_assert_admin).
SELECT set_config('app.staff_id', (SELECT id::text FROM staff WHERE role = 'SYSTEM_ADMIN' AND is_active ORDER BY employee_no LIMIT 1), true);

DO $$
DECLARE
  first_code text; second_code text; c2 uuid; n int; h text;
  a_hash text; b_hash text;
BEGIN
  SELECT sign_in_code INTO first_code FROM tenant ORDER BY created_at LIMIT 1;
  SELECT company_id INTO c2 FROM fn_platform_create_company(
    'Second Fuels Ltd', NULL, NULL, NULL, 'KE', 'KES', 'Africa/Nairobi',
    'Second head office', NULL, 'HO01', 'Second Head', NULL);
  SELECT sign_in_code INTO second_code FROM tenant WHERE id = c2;

  -- 1
  IF second_code IS NULL OR second_code = first_code OR second_code <> 'second-fuels' THEN
    RAISE EXCEPTION 'FAIL 1: codes % and %', first_code, second_code;
  END IF;
  RAISE NOTICE 'ok 1  the new company signs in as %, the first as %', second_code, first_code;

  -- Give both HO01s a password so sign-in can see them.
  h := crypt('Pilot-2026!', gen_salt('bf', 4));
  PERFORM fn_set_password(first_code, 'HO01', h);
  PERFORM fn_set_password(second_code, 'HO01', h);

  -- 2
  SELECT count(*) INTO n FROM fn_auth_lookup('HO01');
  IF n <> 2 OR NOT fn_auth_needs_company() THEN
    RAISE EXCEPTION 'FAIL 2: % rows without a company; needs company = %', n, fn_auth_needs_company();
  END IF;
  RAISE NOTICE 'ok 2  without a company HO01 is two people, and the server says to ask';

  -- 3
  SELECT count(*) INTO n FROM fn_auth_lookup('HO01', second_code) l WHERE l.tenant_id = c2;
  IF n <> 1 OR (SELECT count(*) FROM fn_auth_lookup('HO01', upper(second_code))) <> 1 THEN
    RAISE EXCEPTION 'FAIL 3: % rows for HO01 at %', n, second_code;
  END IF;
  RAISE NOTICE 'ok 3  with the code, sign-in finds that company''s HO01 only (any letter case)';

  -- 4
  SELECT count(*) INTO n FROM fn_auth_lookup('HO01', 'no-such-company');
  IF n <> 0 THEN RAISE EXCEPTION 'FAIL 4: % rows for an unknown code', n; END IF;
  IF fn_auth_diagnose('HO01', 'no-such-company') NOT LIKE 'no company has%' THEN
    RAISE EXCEPTION 'FAIL 4: diagnosis %', fn_auth_diagnose('HO01', 'no-such-company');
  END IF;
  RAISE NOTICE 'ok 4  a wrong code finds nobody, and the log says why';

  -- 5
  BEGIN
    PERFORM fn_set_password('HO01', h);
    RAISE EXCEPTION 'FAIL 5: the two-argument reset ran on a two-company server';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'COMPANY_REQUIRED%' THEN RAISE; END IF;
    RAISE NOTICE 'ok 5  the old reset refuses: %', left(SQLERRM, 70);
  END;

  -- 6
  PERFORM fn_set_password(second_code, 'HO01', crypt('Second-only-1!', gen_salt('bf', 4)));
  SELECT password_hash INTO a_hash FROM fn_auth_lookup('HO01', first_code);
  SELECT password_hash INTO b_hash FROM fn_auth_lookup('HO01', second_code);
  IF a_hash <> h OR b_hash = h THEN RAISE EXCEPTION 'FAIL 6: the reset reached the other company'; END IF;
  RAISE NOTICE 'ok 6  a reset changes one company''s HO01, not the other''s';

  -- 7
  n := fn_set_password(second_code, 'ALL', crypt('All-second-1!', gen_salt('bf', 4)));
  SELECT password_hash INTO a_hash FROM fn_auth_lookup('HO01', first_code);
  IF n <> 1 OR a_hash <> h THEN RAISE EXCEPTION 'FAIL 7: ALL set % people, first company touched: %', n, a_hash <> h; END IF;
  RAISE NOTICE 'ok 7  ALL stays inside its company (% operator)', n;

  -- 8
  UPDATE tenant SET is_active = false WHERE id = c2;
  SELECT count(*) INTO n FROM fn_auth_lookup('HO01', second_code);
  IF n <> 0 OR fn_auth_needs_company() THEN
    RAISE EXCEPTION 'FAIL 8: a switched-off company: % rows, needs company = %', n, fn_auth_needs_company();
  END IF;
  RAISE NOTICE 'ok 8  a switched-off company cannot be signed into, and the screen stops asking';

  UPDATE tenant SET is_active = true WHERE id = c2;

  -- 12 (before 9-11, while the administrator is the actor)
  SELECT count(*) INTO n FROM fn_platform_first_password(c2, crypt('First-pass-1!', gen_salt('bf', 4))) f
   WHERE f.employee_no = 'HO01' AND f.sign_in_code = second_code;
  IF n <> 1 OR NOT (SELECT must_change FROM fn_auth_lookup('HO01', second_code)) THEN
    RAISE EXCEPTION 'FAIL 12: first password for the new company';
  END IF;
  PERFORM set_config('app.staff_id', '10000000-0000-4000-8000-0000000000a1', true);   -- HO01, a company's head office
  BEGIN
    PERFORM fn_platform_first_password(c2, crypt('x-Second-1!', gen_salt('bf', 4)));
    RAISE EXCEPTION 'FAIL 12: head office gave another company a password';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 12  the administrator gives a new company its first password; head office cannot';

  -- 9
  PERFORM set_config('app.tenant_id', (SELECT tenant_id::text FROM staff WHERE id = '10000000-0000-4000-8000-0000000000a1'), true);
  IF fn_issue_temporary_password((SELECT id FROM staff WHERE employee_no = 'SUP01' AND tenant_id <> c2),
                                 crypt('Temp-sup-1!', gen_salt('bf', 4))) <> 'SUP01'
     OR NOT (SELECT must_change FROM fn_auth_lookup('SUP01', first_code)) THEN
    RAISE EXCEPTION 'FAIL 9: head office could not give SUP01 a temporary password';
  END IF;
  RAISE NOTICE 'ok 9  head office gives a supervisor a temporary password, changed at first sign-in';

  -- 10
  PERFORM set_config('app.staff_id', (SELECT id::text FROM staff WHERE employee_no = 'SUP01' AND tenant_id <> c2), true);
  BEGIN
    PERFORM fn_issue_temporary_password((SELECT id FROM staff WHERE employee_no = 'MGR01' AND tenant_id <> c2),
                                        crypt('Temp-mgr-1!', gen_salt('bf', 4)));
    RAISE EXCEPTION 'FAIL 10: a supervisor gave a manager a password';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'MAY_NOT_SET_PASSWORD%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'ok 10  a supervisor may not give a manager a password';

  -- 11
  PERFORM set_config('app.staff_id', '10000000-0000-4000-8000-0000000000a1', true);
  BEGIN
    PERFORM fn_issue_temporary_password((SELECT id FROM staff WHERE employee_no = 'HO01' AND tenant_id = c2),
                                        crypt('Cross-1!', gen_salt('bf', 4)));
    RAISE EXCEPTION 'FAIL 11: head office reached a person of another company';
  EXCEPTION WHEN no_data_found THEN NULL;
  END;
  RAISE NOTICE 'ok 11  one company''s head office cannot reach another company''s people';

  RAISE NOTICE 'TWO COMPANIES: ALL 12 PASSED';
END $$;

ROLLBACK;
