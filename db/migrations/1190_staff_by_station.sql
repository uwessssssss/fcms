-- =============================================================================
-- FCMS v2 -- 1190_staff_by_station.sql   (stress test of 21 Dec 2026)
--
-- A station's manager gives passwords to their own station's people.
--
-- fn_issue_temporary_password checked the company and the appointment rule
-- (fn_may_create_staff), but not the site. The station manager could give the
-- depot supervisor a temporary password and sign in as them: one manager
-- holding two sites' controls, which is what the station lock (1150) ended
-- for every other record. The API now refuses it too (AdminService
-- RequireStaffAsync); this keeps the rule in the database for every path.
-- Head office, auditors and administrators keep the whole company
-- (fn_station_scope_ok).
-- =============================================================================

-- fn_station_scope_ok reads the actor's site kind; fcms_auth, which owns the
-- function below, may read those two columns and nothing else of a site.
GRANT SELECT (id, kind) ON site TO fcms_auth;

CREATE OR REPLACE FUNCTION fn_issue_temporary_password(p_staff uuid, p_hash text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_actor  uuid := NULLIF(current_setting('app.staff_id', true), '')::uuid;
  v_tenant uuid := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  t staff%ROWTYPE;
BEGIN
  IF p_hash IS NULL OR p_hash !~ '^\$2[aby]\$[0-9]{2}\$.{53}$' THEN
    RAISE EXCEPTION 'NOT_A_BCRYPT_HASH: refusing to store a password hash that is not bcrypt.' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO t FROM staff WHERE id = p_staff;
  IF NOT FOUND OR t.tenant_id IS DISTINCT FROM v_tenant THEN
    RAISE EXCEPTION 'STAFF_NOT_FOUND: no such person in this company' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT fn_station_scope_ok(t.site_id) THEN
    RAISE EXCEPTION 'OTHER_STATION: that person works at another station; only its own manager, or head office, can give them a password'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF t.role = 'ATTENDANT' THEN
    RAISE EXCEPTION 'ATTENDANT_NO_SIGN_IN: attendants do not sign in; they are recorded by their supervisor' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT t.is_active THEN
    RAISE EXCEPTION 'STAFF_SWITCHED_OFF: switch this person on before giving them a password' USING ERRCODE = 'check_violation';
  END IF;
  IF v_actor IS NULL OR v_actor = p_staff THEN
    RAISE EXCEPTION 'OWN_PASSWORD: change your own password from your account, not here' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT COALESCE(fn_may_create_staff(v_actor, t.role), FALSE) THEN
    RAISE EXCEPTION 'MAY_NOT_SET_PASSWORD: only someone who could appoint a % may give them a password', lower(t.role::text)
      USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO staff_credential (staff_id, password_hash, must_change)
  VALUES (p_staff, p_hash, TRUE)
  ON CONFLICT (staff_id) DO UPDATE
    SET password_hash = EXCLUDED.password_hash, password_set_at = now(),
        must_change = TRUE, failed_logins = 0, locked_until = NULL;
  RETURN t.employee_no;
END $$;
ALTER FUNCTION fn_issue_temporary_password(uuid, text) OWNER TO fcms_auth;
REVOKE ALL ON FUNCTION fn_issue_temporary_password(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_issue_temporary_password(uuid, text) TO fcms_app;
