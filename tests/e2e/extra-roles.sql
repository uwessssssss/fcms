-- =============================================================================
-- The auditor and the depot manager, so the end-to-end test can sign in as
-- each. The seeds now have both (AUD01 Florence Achieng, DEP01 Brian
-- Tumusiime); this stays for a database built from an older dump, and does
-- nothing where they exist. Run after deploy/db/10-fcms-demo.sh; -v pw=the
-- demo password.
-- =============================================================================
\set ON_ERROR_STOP 1
INSERT INTO staff (tenant_id, site_id, employee_no, full_name, role, is_active)
SELECT s.tenant_id, s.id, v.no, v.name, v.role::staff_role, TRUE
  FROM (VALUES ('AUD01', 'Demo Auditor', 'AUDITOR', 'HEAD_OFFICE'),
               ('DEP01', 'Demo Depot Manager', 'MANAGER', 'DEPOT')) v(no, name, role, kind)
  JOIN site s ON s.kind = v.kind::site_kind
ON CONFLICT DO NOTHING;
SELECT fn_set_password('ALL', crypt(:'pw', gen_salt('bf', 12)));
UPDATE staff_credential SET must_change = FALSE;
SELECT 'e2e roles: ' || string_agg(employee_no || ' ' || role, ', ' ORDER BY employee_no)
  FROM staff WHERE employee_no IN ('AUD01', 'DEP01');
