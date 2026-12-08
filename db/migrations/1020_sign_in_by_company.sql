-- =============================================================================
-- 1020  Signing in to one company on a server that holds several.
--
-- Employee numbers are unique within a company (staff_tenant_id_employee_no_key),
-- not across companies, and every company starts with an HO01. Sign-in looked
-- a person up by employee number alone: with a second company on the server,
-- fn_auth_lookup('HO01') returned two rows, the API's QuerySingleOrDefault
-- threw, and NEITHER company's head office could sign in. The command line's
-- password reset matched across companies too, and its 'ALL' reset every
-- operator of every company on the server.
--
-- Each company now has a sign-in code ("astro-investments"), made from its
-- name when it is created, unique on the server and shown to the
-- administrator. The sign-in screen asks for it only when the server holds
-- more than one active company. A server with one company signs in exactly
-- as before.
-- =============================================================================

-- A code from a name: lower case, letters, digits and hyphens, at most 24.
CREATE OR REPLACE FUNCTION fn_sign_in_code_for(p_name text, p_except uuid DEFAULT NULL)
RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE base text; code text; n int := 1;
BEGIN
  -- Runs of anything else become one hyphen; none at either end.
  -- 'Astro Investments Ltd.' is astro-investments: a legal suffix says
  -- nothing a person needs to type.
  base := regexp_replace(lower(coalesce(p_name, '')), '[^a-z0-9]+', '-', 'g');
  base := regexp_replace(base, '^-+|-+$', '', 'g');
  base := regexp_replace(base, '-(ltd|limited|plc|inc|llc|co)$', '');
  base := regexp_replace(left(base, 21), '-+$', '');
  IF length(base) < 2 THEN base := 'company'; END IF;
  code := base;
  WHILE EXISTS (SELECT 1 FROM tenant WHERE sign_in_code = code AND id IS DISTINCT FROM p_except) LOOP
    n := n + 1;
    code := base || '-' || n;
  END LOOP;
  RETURN code;
END $$;

-- The empty default is replaced by the trigger below before the row is
-- stored; it lets the inserts that name no code (every existing one) stand.
ALTER TABLE tenant ADD COLUMN sign_in_code text DEFAULT '';
UPDATE tenant t SET sign_in_code = fn_sign_in_code_for(t.name, t.id)
 WHERE sign_in_code IS NULL OR sign_in_code = '';
-- One at a time above would collide for two companies of the same name in one
-- statement; settle any duplicates left.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT id, name FROM tenant t
            WHERE EXISTS (SELECT 1 FROM tenant o WHERE o.sign_in_code = t.sign_in_code AND o.id < t.id)
  LOOP
    UPDATE tenant SET sign_in_code = fn_sign_in_code_for(r.name, r.id) WHERE id = r.id;
  END LOOP;
END $$;
ALTER TABLE tenant ALTER COLUMN sign_in_code SET NOT NULL;
ALTER TABLE tenant ADD CONSTRAINT tenant_sign_in_code_key UNIQUE (sign_in_code);
ALTER TABLE tenant ADD CONSTRAINT tenant_sign_in_code_shape
  CHECK (sign_in_code ~ '^[a-z0-9][a-z0-9-]{1,23}$');

-- Every way a company is made (the platform screen, the production install,
-- the seeds) gets its code without being changed.
CREATE OR REPLACE FUNCTION trg_tenant_sign_in_code() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.sign_in_code IS NULL OR NEW.sign_in_code = '' THEN
    NEW.sign_in_code := fn_sign_in_code_for(NEW.name, NEW.id);
  ELSE
    NEW.sign_in_code := lower(trim(NEW.sign_in_code));
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tenant_sign_in_code BEFORE INSERT ON tenant
  FOR EACH ROW EXECUTE FUNCTION trg_tenant_sign_in_code();

-- ---------------------------------------------------------------------------
-- Sign-in.
-- ---------------------------------------------------------------------------
-- Sign-in runs before any company is known, as fcms_auth. It may read which
-- companies exist, whether they are active and their codes; nothing else.
GRANT SELECT (id, is_active, sign_in_code) ON tenant TO fcms_auth;

-- Whether the sign-in screen must ask for the company. Says nothing about who
-- works anywhere; the number of companies on a server is not a secret worth
-- the cost of asking everyone.
CREATE OR REPLACE FUNCTION fn_auth_needs_company() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT count(*) > 1 FROM tenant WHERE is_active
$$;
ALTER FUNCTION fn_auth_needs_company() OWNER TO fcms_auth;
REVOKE ALL ON FUNCTION fn_auth_needs_company() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_auth_needs_company() TO fcms_app;

DROP FUNCTION IF EXISTS fn_auth_lookup(text);
CREATE OR REPLACE FUNCTION fn_auth_lookup(p_employee_no text, p_company text DEFAULT NULL)
RETURNS TABLE(staff_id uuid, tenant_id uuid, site_id uuid, full_name text, role staff_role,
              password_hash text, must_change boolean, failed_logins integer,
              locked_until timestamptz, is_active boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.id, s.tenant_id, s.site_id, s.full_name, s.role,
         c.password_hash, c.must_change, c.failed_logins, c.locked_until, s.is_active
    FROM staff s
    JOIN staff_credential c ON c.staff_id = s.id
    JOIN tenant t ON t.id = s.tenant_id AND t.is_active
   WHERE s.employee_no = p_employee_no AND s.is_active
     AND (NULLIF(trim(p_company), '') IS NULL OR t.sign_in_code = lower(trim(p_company)));
$$;
ALTER FUNCTION fn_auth_lookup(text, text) OWNER TO fcms_auth;
REVOKE ALL ON FUNCTION fn_auth_lookup(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_auth_lookup(text, text) TO fcms_app;

DROP FUNCTION IF EXISTS fn_auth_diagnose(text);
CREATE OR REPLACE FUNCTION fn_auth_diagnose(p_employee_no text, p_company text DEFAULT NULL)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH who AS (
    SELECT s.* FROM staff s JOIN tenant t ON t.id = s.tenant_id
     WHERE s.employee_no = p_employee_no
       AND (NULLIF(trim(p_company), '') IS NULL OR t.sign_in_code = lower(trim(p_company))))
  SELECT CASE
    WHEN NULLIF(trim(p_company), '') IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM tenant WHERE sign_in_code = lower(trim(p_company)))
      THEN 'no company has the sign-in code ' || p_company
    WHEN NOT EXISTS (SELECT 1 FROM who) THEN 'no such employee number'
    WHEN NOT EXISTS (SELECT 1 FROM who WHERE is_active) THEN 'the account is switched off'
    WHEN NOT EXISTS (SELECT 1 FROM who s JOIN staff_credential c ON c.staff_id = s.id)
      THEN 'no password has ever been set for this account -- run --set-password'
    WHEN (SELECT count(*) FROM who WHERE is_active) > 1
      THEN 'the employee number is used in more than one company; the company was not given'
    ELSE 'the password did not match'
  END;
$$;
ALTER FUNCTION fn_auth_diagnose(text, text) OWNER TO fcms_auth;
REVOKE ALL ON FUNCTION fn_auth_diagnose(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_auth_diagnose(text, text) TO fcms_app;

-- ---------------------------------------------------------------------------
-- The command line's password reset, one company at a time.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_set_password(p_company text, p_who text, p_hash text)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_tenant uuid; v_n int;
BEGIN
  IF p_hash IS NULL OR p_hash !~ '^\$2[aby]\$[0-9]{2}\$.{53}$' THEN
    RAISE EXCEPTION 'NOT_A_BCRYPT_HASH: refusing to store a password hash that is not bcrypt.'
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT id INTO v_tenant FROM tenant WHERE sign_in_code = lower(trim(p_company));
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'NO_SUCH_COMPANY: no company has the sign-in code %. The Companies screen lists them.', p_company
      USING ERRCODE = 'no_data_found';
  END IF;
  INSERT INTO staff_credential (staff_id, password_hash, must_change)
  SELECT id, p_hash, TRUE
    FROM staff
   WHERE tenant_id = v_tenant AND role <> 'ATTENDANT' AND is_active
     AND (upper(p_who) = 'ALL' OR employee_no = p_who)
  ON CONFLICT (staff_id) DO UPDATE
    SET password_hash = EXCLUDED.password_hash, password_set_at = now(),
        must_change = TRUE, failed_logins = 0, locked_until = NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;
ALTER FUNCTION fn_set_password(text, text, text) OWNER TO fcms_auth;
REVOKE ALL ON FUNCTION fn_set_password(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_set_password(text, text, text) TO fcms_app;

-- The two-argument form keeps working where it is unambiguous: a server with
-- one company (the production install, the demo, the tests). With more than
-- one it refuses and says how to name the company.
CREATE OR REPLACE FUNCTION fn_set_password(p_who text, p_hash text)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_code text; v_n int;
BEGIN
  SELECT count(*) INTO v_n FROM tenant;
  IF v_n > 1 THEN
    RAISE EXCEPTION 'COMPANY_REQUIRED: this server holds % companies. Name one: --set-password <sign-in code> % <password>', v_n, p_who
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT sign_in_code INTO v_code FROM tenant;
  IF v_code IS NULL THEN
    RAISE EXCEPTION 'NO_COMPANY: this database has no company yet' USING ERRCODE = 'no_data_found';
  END IF;
  RETURN fn_set_password(v_code, p_who, p_hash);
END $$;

-- ---------------------------------------------------------------------------
-- The administrator sees each company's code, to hand it to the client.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS fn_platform_companies();
CREATE OR REPLACE FUNCTION fn_platform_companies()
RETURNS TABLE(id uuid, name text, legal_name text, registration_no text, country_code text,
              base_currency text, default_tz text, head_office_id uuid, head_office_name text,
              site_count integer, staff_count integer, is_active boolean, sign_in_code text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
BEGIN
  PERFORM fn_platform_assert_admin();
  RETURN QUERY
  SELECT t.id, t.name, t.legal_name, t.registration_no,
         t.country_code::text, t.base_currency::text, t.default_tz, t.head_office_id, ho.name,
         (SELECT count(*) FROM site s
           WHERE s.tenant_id = t.id AND s.kind <> 'HEAD_OFFICE')::int,
         (SELECT count(*) FROM staff st
           WHERE st.tenant_id = t.id AND st.is_active)::int,
         t.is_active, t.sign_in_code
    FROM tenant t
    LEFT JOIN site ho ON ho.id = t.head_office_id
   ORDER BY t.name;
END $$;
ALTER FUNCTION fn_platform_companies() OWNER TO fcms_platform;
REVOKE ALL ON FUNCTION fn_platform_companies() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_platform_companies() TO fcms_app;

-- ---------------------------------------------------------------------------
-- A first or temporary password, given from the screens.
--
-- Nothing in the application could set a password: the people screen said "a
-- temporary password will be sent to the user's email", and nothing sends
-- email. Every new supervisor at a client needed someone with a shell on the
-- server. Now whoever may appoint a person may give them a temporary
-- password; the API makes it, shows it once, and the person must change it
-- at their first sign-in. The administrator does the same for a new
-- company's first head office person.
-- ---------------------------------------------------------------------------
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

-- fcms_auth owns the next function and must be able to ask whether the
-- caller is the administrator.
GRANT EXECUTE ON FUNCTION fn_platform_assert_admin() TO fcms_auth;

-- The administrator, for a company they created: its first head office
-- person, who can then appoint everyone else.
CREATE OR REPLACE FUNCTION fn_platform_first_password(p_company uuid, p_hash text)
RETURNS TABLE(employee_no text, full_name text, sign_in_code text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE v_staff uuid;
BEGIN
  PERFORM fn_platform_assert_admin();
  IF p_hash IS NULL OR p_hash !~ '^\$2[aby]\$[0-9]{2}\$.{53}$' THEN
    RAISE EXCEPTION 'NOT_A_BCRYPT_HASH: refusing to store a password hash that is not bcrypt.' USING ERRCODE = 'check_violation';
  END IF;
  SELECT s.id INTO v_staff FROM staff s
   WHERE s.tenant_id = p_company AND s.role = 'HEAD_OFFICE' AND s.is_active
   ORDER BY s.created_at, s.employee_no LIMIT 1;
  IF v_staff IS NULL THEN
    RAISE EXCEPTION 'NO_HEAD_OFFICE_PERSON: this company has no active head office person to sign in' USING ERRCODE = 'no_data_found';
  END IF;
  INSERT INTO staff_credential (staff_id, password_hash, must_change)
  VALUES (v_staff, p_hash, TRUE)
  ON CONFLICT (staff_id) DO UPDATE
    SET password_hash = EXCLUDED.password_hash, password_set_at = now(),
        must_change = TRUE, failed_logins = 0, locked_until = NULL;
  RETURN QUERY SELECT s.employee_no, s.full_name, t.sign_in_code
                 FROM staff s JOIN tenant t ON t.id = s.tenant_id WHERE s.id = v_staff;
END $$;
ALTER FUNCTION fn_platform_first_password(uuid, text) OWNER TO fcms_auth;
REVOKE ALL ON FUNCTION fn_platform_first_password(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_platform_first_password(uuid, text) TO fcms_app;
