-- =============================================================================
-- FCMS v2 -- 1150_station_lock.sql   (audit of 16 Dec 2026, item 13)
--
-- 530 let a MANAGER or SUPERVISOR from any station of the company write a
-- depot's records: the depot was run on the stations' people then. Depots now
-- have their own (a depot manager and supervisor), and the company says its
-- station staff do not work across sites. So the exception goes:
--
--   anywhere      HEAD_OFFICE, DIRECTOR, SYSTEM_ADMIN, ADMIN, AUDITOR, and
--                 anyone based at the head office
--   own site      everyone else -- a station's people their station, a
--                 depot's people their depot
--
-- Reads use the same function (StationScope, RequireSiteView), so a station
-- supervisor no longer sees a depot's shifts and loads either.
-- =============================================================================

CREATE OR REPLACE FUNCTION fn_station_scope_ok(p_site uuid)
RETURNS boolean LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_actor uuid := NULLIF(current_setting('app.staff_id', true), '')::uuid;
  v_role staff_role; v_home uuid; v_home_kind site_kind;
BEGIN
  IF v_actor IS NULL OR p_site IS NULL THEN
    RETURN TRUE;
  END IF;
  SELECT s.role, s.site_id, si.kind INTO v_role, v_home, v_home_kind
    FROM staff s LEFT JOIN site si ON si.id = s.site_id
   WHERE s.id = v_actor;
  IF v_role IS NULL THEN
    RETURN FALSE;                    -- an acting person this company cannot see
  END IF;
  RETURN v_role IN ('HEAD_OFFICE', 'DIRECTOR', 'SYSTEM_ADMIN', 'ADMIN', 'AUDITOR')
      OR v_home_kind = 'HEAD_OFFICE'
      OR v_home = p_site;
END $$;
