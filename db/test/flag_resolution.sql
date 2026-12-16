-- =============================================================================
-- FCMS -- test/flag_resolution.sql   (1100; audit of 16 Dec 2026, item 1)
--
-- A supervisor could clear any CRITICAL flag, including the one raised about
-- their own moved opening reading: SUP02 opened N1 500 L high with a reason,
-- then cleared the flag meant for the manager. The flag was the only control
-- left on that reason.
--
-- On the seeded open shift, opened by SUP01:
--   1  SUP01 cannot clear a flag on the shift they opened, CRITICAL or not
--   2  SUP02, another supervisor, cannot clear a CRITICAL flag at all
--   3  SUP02 may clear an ordinary (WARN) flag on someone else's shift
--   4  MGR01, a manager, clears the CRITICAL flag
--   5  the accountant and head office clear CRITICAL flags too
-- Run AFTER the seeds. Rolls back.
-- =============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
BEGIN;
SELECT set_config('app.tenant_id', '0a000000-0000-4000-8000-000000000001', true) \gset

CREATE TEMP TABLE f AS
SELECT s.id AS shift, s.opened_by AS opener, s.site_id AS site FROM shift s WHERE s.state = 'OPEN';

CREATE FUNCTION pg_temp.flag(p_level text, p_code text) RETURNS bigint LANGUAGE sql AS $$
  INSERT INTO exception_flag (tenant_id, site_id, shift_id, entity, entity_id, code, level, detail)
  SELECT '0a000000-0000-4000-8000-000000000001', f.site, f.shift, 'shift', f.shift::text, p_code, p_level::severity, '{}'::jsonb
    FROM f RETURNING id;
$$;
CREATE FUNCTION pg_temp.clear(p_flag bigint, p_staff uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('app.staff_id', p_staff::text, true);
  UPDATE exception_flag SET resolved_by = p_staff, resolved_at = now(), resolution = 'Checked against the meter photo'
   WHERE id = p_flag AND resolved_at IS NULL;
END $$;
CREATE FUNCTION pg_temp.refused(p_flag bigint, p_staff uuid, p_code text, p_what text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    PERFORM pg_temp.clear(p_flag, p_staff);
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE p_code || '%' THEN RAISE EXCEPTION 'FLAGS %: refused, but with: %', p_what, SQLERRM; END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'FLAGS %: was allowed', p_what;
END $$;

DO $$
DECLARE
  sup01 uuid := '10000000-0000-4000-8000-000000000002';
  sup02 uuid := '10000000-0000-4000-8000-000000000003';
  mgr01 uuid := '10000000-0000-4000-8000-000000000001';
  acc01 uuid := '10000000-0000-4000-8000-000000000004';
  ho01  uuid := '10000000-0000-4000-8000-0000000000a1';
  crit bigint; warn bigint; c2 bigint; c3 bigint;
BEGIN
  IF (SELECT opener FROM f) <> sup01 THEN RAISE EXCEPTION 'FLAGS: the seeded shift was not opened by SUP01'; END IF;
  crit := pg_temp.flag('CRITICAL', 'OPENING_NOT_LAST_CLOSE');
  warn := pg_temp.flag('WARN', 'STOCK_VARIANCE');

  PERFORM pg_temp.refused(crit, sup01, 'FLAG_OWN_ENTRY', '1 (opener, CRITICAL)');
  PERFORM pg_temp.refused(warn, sup01, 'FLAG_OWN_ENTRY', '1 (opener, WARN)');
  PERFORM pg_temp.refused(crit, sup02, 'FLAG_CRITICAL_ROLE', '2 (another supervisor, CRITICAL)');
  RAISE NOTICE 'ok  1-2: SUP01 cannot clear flags on the shift they opened; SUP02 cannot clear a CRITICAL';

  PERFORM pg_temp.clear(warn, sup02);
  IF (SELECT resolved_by FROM exception_flag WHERE id = warn) IS DISTINCT FROM sup02 THEN RAISE EXCEPTION 'FLAGS 3: not cleared'; END IF;
  PERFORM pg_temp.clear(crit, mgr01);
  IF (SELECT resolved_by FROM exception_flag WHERE id = crit) IS DISTINCT FROM mgr01 THEN RAISE EXCEPTION 'FLAGS 4: not cleared'; END IF;
  c2 := pg_temp.flag('CRITICAL', 'CASH_SHORT');
  c3 := pg_temp.flag('CRITICAL', 'STOCK_VARIANCE');
  PERFORM pg_temp.clear(c2, acc01);
  PERFORM set_config('app.tenant_id', '0a000000-0000-4000-8000-000000000001', true);
  PERFORM pg_temp.clear(c3, ho01);
  IF (SELECT count(*) FROM exception_flag WHERE id IN (c2, c3) AND resolved_at IS NOT NULL) <> 2 THEN
    RAISE EXCEPTION 'FLAGS 5: the accountant or head office could not clear a CRITICAL';
  END IF;
  RAISE NOTICE 'ok  3-5: SUP02 clears a warning; the manager, the accountant and head office clear CRITICAL flags';
END $$;

ROLLBACK;
