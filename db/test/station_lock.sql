-- =============================================================================
-- FCMS -- test/station_lock.sql   (1150; audit of 16 Dec 2026, item 13)
--
-- Station staff do not work across sites. A station's manager or supervisor
-- may no longer write a depot's records (530 let them), and a depot's people
-- never could write a station's:
--   1  a station manager and supervisor are refused at the depot, by the trigger
--   2  the depot's own manager and supervisor write there
--   3  the depot's people are refused at the station
--   4  head office writes at both; each site's people at their own
-- Run AFTER the seeds (one_station, depot). Rolls back.
-- =============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
BEGIN;
SELECT set_config('app.tenant_id', '0a000000-0000-4000-8000-000000000001', true) \gset

CREATE TEMP TABLE lock_case (who text, staff uuid, site uuid, tank uuid, allowed boolean) ON COMMIT DROP;
INSERT INTO lock_case
SELECT c.who, s.id, si.id,
       (SELECT id FROM tank WHERE site_id = si.id ORDER BY code LIMIT 1), c.allowed
  FROM (VALUES ('MGR01', 'KIB-DEP', false), ('SUP01', 'KIB-DEP', false),
               ('DEP01', 'KIB-DEP', true),  ('DSUP01', 'KIB-DEP', true),
               ('DEP01', 'KIB01', false),   ('DSUP01', 'KIB01', false),
               ('HO01', 'KIB-DEP', true),   ('HO01', 'KIB01', true),
               ('MGR01', 'KIB01', true),    ('SUP01', 'KIB01', true)) AS c(who, site_code, allowed)
  JOIN staff s ON s.employee_no = c.who AND s.tenant_id = '0a000000-0000-4000-8000-000000000001'
  JOIN site si ON si.code = c.site_code AND si.tenant_id = '0a000000-0000-4000-8000-000000000001';

DO $$
DECLARE c record; ok boolean; n int := 0;
BEGIN
  IF (SELECT count(*) FROM lock_case) <> 10 THEN
    RAISE EXCEPTION 'LOCK: the seeds are missing a person, a site or a tank';
  END IF;
  FOR c IN SELECT * FROM lock_case LOOP
    PERFORM set_config('app.staff_id', c.staff::text, true);
    IF fn_station_scope_ok(c.site) IS DISTINCT FROM c.allowed THEN
      RAISE EXCEPTION 'LOCK: % at % should be %', c.who, c.site, CASE WHEN c.allowed THEN 'allowed' ELSE 'refused' END;
    END IF;
    BEGIN
      INSERT INTO dip_reading (tenant_id, site_id, tank_id, context, dip_mm, water_dip_mm,
                               gross_litres, water_litres, product_litres, evidence, recorded_by, captured_at)
      VALUES ('0a000000-0000-4000-8000-000000000001', c.site, c.tank, 'SPOT_CHECK', NULL, 0,
              1000, 0, 1000, 'PENDING', c.staff, now());
      ok := true;
    EXCEPTION WHEN check_violation THEN
      IF SQLERRM NOT LIKE 'OTHER_STATION%' THEN RAISE; END IF;
      ok := false;
    END;
    IF ok IS DISTINCT FROM c.allowed THEN
      RAISE EXCEPTION 'LOCK: % writing a dip at % was %', c.who, c.site, CASE WHEN ok THEN 'let through' ELSE 'refused' END;
    END IF;
    n := n + 1;
  END LOOP;
  RAISE NOTICE 'ok  1-4: % cases -- station staff refused at the depot, depot staff at the station, head office everywhere', n;
END $$;

ROLLBACK;
