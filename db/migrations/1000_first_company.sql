-- =============================================================================
-- FCMS v2 -- 1000_first_company.sql
--
-- An empty install had no way to make its first company. Every platform
-- function asks for a system administrator first (fn_platform_assert_admin),
-- and a system administrator is a person in a company -- so until one company
-- existed, none could be made except by hand-written SQL, which is how the
-- demo seeds do it.
--
-- fn_install_company makes the first company, once, on an empty database:
-- the company with its currency and clock, its head office, and two people --
-- a system administrator (SYSADMIN) and a head office user (HO01). Everything
-- after that (stations, tanks, pumps, staff, prices, opening balances) is done
-- from the screens.
--
-- Only the database owner may call it: the production deploy runs it at setup
-- (deploy/db/10-fcms.sh). The application cannot, and it refuses once any
-- company exists.
-- =============================================================================

CREATE OR REPLACE FUNCTION fn_install_company(
  p_name text, p_currency text, p_country text, p_timezone text,
  p_head_office_name text, p_admin_name text, p_head_office_person text)
RETURNS uuid
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_company uuid; v_ho uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM tenant) THEN
    RAISE EXCEPTION
      'ALREADY_INSTALLED: this database already has a company. Further '
      'companies are made by the system administrator, from the screens.'
      USING ERRCODE = 'check_violation';
  END IF;
  IF coalesce(btrim(p_name), '') = '' OR coalesce(btrim(p_head_office_name), '') = ''
     OR coalesce(btrim(p_admin_name), '') = '' OR coalesce(btrim(p_head_office_person), '') = '' THEN
    RAISE EXCEPTION
      'INSTALL_INCOMPLETE: the company, its head office and both people need a name.'
      USING ERRCODE = 'check_violation';
  END IF;

  -- As fn_platform_create_company makes a company: the chart of accounts is
  -- seeded by the tenant trigger (610), the variance bands by the policy row.
  INSERT INTO tenant (name, country_code, base_currency, default_tz, is_active)
  VALUES (btrim(p_name), upper(p_country), upper(p_currency), p_timezone, true)
  RETURNING tenant.id INTO v_company;

  INSERT INTO tenant_policy (tenant_id) VALUES (v_company)
  ON CONFLICT (tenant_id) DO NOTHING;

  INSERT INTO site (tenant_id, code, name, kind, timezone, day_starts_at, is_active)
  VALUES (v_company, 'HO', btrim(p_head_office_name), 'HEAD_OFFICE', p_timezone, '00:00', true)
  RETURNING site.id INTO v_ho;

  UPDATE tenant SET head_office_id = v_ho WHERE tenant.id = v_company;

  INSERT INTO income_category (tenant_id, code, name)
  SELECT v_company, c.code, c.name
    FROM (VALUES ('CARWASH', 'Car wash'), ('TYRES', 'Tyre service'),
                 ('RENT', 'Rent received'), ('PARKING', 'Parking'),
                 ('OTHER', 'Other income')) AS c(code, name)
  ON CONFLICT (tenant_id, code) DO NOTHING;

  -- The two first sign-ins. Their passwords are set by the deploy, to be
  -- changed at first sign-in; they then appoint everyone else.
  INSERT INTO staff (tenant_id, site_id, employee_no, full_name, role) VALUES
    (v_company, v_ho, 'SYSADMIN', btrim(p_admin_name), 'SYSTEM_ADMIN'),
    (v_company, v_ho, 'HO01', btrim(p_head_office_person), 'HEAD_OFFICE');

  RETURN v_company;
END $$;

REVOKE ALL ON FUNCTION fn_install_company(text, text, text, text, text, text, text) FROM PUBLIC;
