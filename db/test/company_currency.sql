-- =============================================================================
-- FCMS v2 -- test/company_currency.sql
--
-- A company keeps its books in its own currency (770):
--   * only the East African currencies and US dollars are accepted;
--   * the books' controls are labelled in the company's currency, not 'UGX'.
-- Run after the seeds. Rolls back.
-- =============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
BEGIN;
SELECT set_config('app.tenant_id', (SELECT id::text FROM tenant ORDER BY created_at LIMIT 1), true) \gset

DO $$
DECLARE u text;
BEGIN
  BEGIN
    UPDATE tenant SET base_currency = 'XYZ';
    RAISE EXCEPTION 'FAIL company currency: XYZ was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  UPDATE tenant SET base_currency = 'KES' WHERE id = current_setting('app.tenant_id')::uuid;
  IF fn_tenant_currency() <> 'KES' THEN
    RAISE EXCEPTION 'FAIL company currency: the session reads %, not KES', fn_tenant_currency();
  END IF;
  SELECT string_agg(DISTINCT unit, ',') INTO u FROM fn_gl_controls(current_date) WHERE unit NOT IN ('L', 'items');
  IF u IS DISTINCT FROM 'KES' THEN
    RAISE EXCEPTION 'FAIL company currency: the books'' controls are labelled %, not KES', u;
  END IF;
  RAISE NOTICE 'PASS  company currency: XYZ refused; a Kenyan company''s books are in KES';
END $$;
ROLLBACK;
