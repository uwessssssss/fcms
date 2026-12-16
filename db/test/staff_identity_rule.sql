-- =============================================================================
-- FCMS -- test/staff_identity_rule.sql   (1110; audit of 16 Dec 2026, item 2)
--
-- The appointment rule (280/290) watched only role and is_active, so MGR01
-- could change MGR02's employee number -- the sign-in code -- or name through
-- PUT /api/admin/staff/{id}, lock the other manager out, and remove the
-- person who reviews their shifts. Changing someone's identity is now held to
-- the same rule as changing their role: only someone who could have appointed
-- them may.
--   1  MGR01 cannot change the other manager's employee number
--   2  MGR01 cannot change the other manager's name
--   3  MGR01 still corrects an attendant's name and number
--   4  head office still changes a manager's number
--   5  a phone number change is not identity: MGR01 may not, either
--      (it is how a reset reaches them)
-- Run AFTER the seeds. Rolls back.
-- =============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
BEGIN;
SELECT set_config('app.tenant_id', '0a000000-0000-4000-8000-000000000001', true) \gset

CREATE FUNCTION pg_temp.as_staff(p uuid) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('app.staff_id', p::text, true);
$$;
CREATE FUNCTION pg_temp.refused(p_sql text, p_code text, p_what text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE p_code || '%' THEN RAISE EXCEPTION 'STAFF %: refused, but with: %', p_what, SQLERRM; END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'STAFF %: was allowed', p_what;
END $$;

DO $$
DECLARE
  mgr01 uuid := '10000000-0000-4000-8000-000000000001';
  mgr02 uuid := '10000000-0000-4000-8000-000000000005';
  att01 uuid := '10000000-0000-4000-8000-000000000010';
  ho01  uuid := '10000000-0000-4000-8000-0000000000a1';
BEGIN
  IF (SELECT role::text FROM staff WHERE id = mgr02) <> 'MANAGER' THEN RAISE EXCEPTION 'STAFF: MGR02 is not a manager in the seeds'; END IF;

  PERFORM pg_temp.as_staff(mgr01);
  PERFORM pg_temp.refused(format('UPDATE staff SET employee_no = %L WHERE id = %L', 'LOCKED', mgr02),
                          'MAY_NOT_CHANGE_IDENTITY', '1 (manager renumbers the other manager)');
  PERFORM pg_temp.refused(format('UPDATE staff SET full_name = %L WHERE id = %L', 'Someone else', mgr02),
                          'MAY_NOT_CHANGE_IDENTITY', '2 (manager renames the other manager)');
  PERFORM pg_temp.refused(format('UPDATE staff SET phone = %L WHERE id = %L', '+256700000000', mgr02),
                          'MAY_NOT_CHANGE_IDENTITY', '5 (manager changes the other manager''s phone)');
  RAISE NOTICE 'ok  1-2,5: a manager cannot renumber, rename or re-phone the other manager';

  UPDATE staff SET full_name = full_name || ' (corrected)', employee_no = 'ATT01B' WHERE id = att01;
  IF (SELECT employee_no FROM staff WHERE id = att01) <> 'ATT01B' THEN RAISE EXCEPTION 'STAFF 3: not saved'; END IF;

  PERFORM pg_temp.as_staff(ho01);
  UPDATE staff SET employee_no = 'MGR02B' WHERE id = mgr02;
  IF (SELECT employee_no FROM staff WHERE id = mgr02) <> 'MGR02B' THEN RAISE EXCEPTION 'STAFF 4: not saved'; END IF;
  RAISE NOTICE 'ok  3-4: the manager corrects an attendant; head office renumbers a manager';
END $$;

ROLLBACK;
