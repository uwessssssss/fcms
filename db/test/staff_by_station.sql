-- =============================================================================
-- FCMS -- test/staff_by_station.sql   (1190; stress test of 21 Dec 2026)
--
-- A temporary password, given across sites:
--   1  the station manager cannot give the depot supervisor one
--   2  the depot manager cannot give the station supervisor one
--   3  each manager can give their own supervisor one
--   4  head office can give either
-- Run AFTER the seeds (one_station, depot). Rolls back.
-- =============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
BEGIN;
SELECT set_config('app.tenant_id', '0a000000-0000-4000-8000-000000000001', true) \gset
CREATE EXTENSION IF NOT EXISTS pgcrypto;
DO $$
DECLARE c record; ok boolean; h text := crypt('Stress-2026!', gen_salt('bf', 4));
BEGIN
  FOR c IN SELECT * FROM (VALUES ('MGR01', 'DSUP01', false), ('DEP01', 'SUP01', false),
                                 ('MGR01', 'SUP01', true),   ('DEP01', 'DSUP01', true),
                                 ('HO01', 'SUP01', true),    ('HO01', 'DSUP01', true)) v(actor, target, allowed) LOOP
    PERFORM set_config('app.staff_id', (SELECT id::text FROM staff WHERE employee_no = c.actor AND tenant_id = '0a000000-0000-4000-8000-000000000001'), true);
    BEGIN
      PERFORM fn_issue_temporary_password((SELECT id FROM staff WHERE employee_no = c.target AND tenant_id = '0a000000-0000-4000-8000-000000000001'), h);
      ok := true;
    EXCEPTION WHEN insufficient_privilege THEN ok := false;
    END;
    IF ok IS DISTINCT FROM c.allowed THEN
      RAISE EXCEPTION 'STAFF BY STATION: % giving % a password should be %', c.actor, c.target, CASE WHEN c.allowed THEN 'allowed' ELSE 'refused' END;
    END IF;
    RAISE NOTICE 'ok  % gives % a temporary password: %', c.actor, c.target, CASE WHEN ok THEN 'allowed' ELSE 'refused' END;
  END LOOP;
END $$;
ROLLBACK;
