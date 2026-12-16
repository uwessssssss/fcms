-- =============================================================================
-- FCMS -- test/group_view.sql   (1090)
--
-- Two companies -- the seeded Ugandan one and a Kenyan one made here -- in one
-- group reporting in USD, and a third company outside it.
--   1  head office of a company in the group reads both companies' totals,
--      each in its own currency, with that month's rates
--   2  the totals are the ledger's: Uganda's month of fuel sales and its
--      fuel stock at the month's end, recomputed here from gl_line
--   3  a currency with no rate for the month comes back with its rate NULL
--      (never 0, never guessed); once set, the rate is returned
--   4  a company outside the group is not in it; its head office is refused
--   5  a supervisor (no group.view) is refused; an auditor reads but cannot set
--   6  the reporting currency's own rate cannot be set; nor a currency no
--      company in the group keeps; nor a rate of 0
--   7  the app still cannot read the group's tables directly
-- Run AFTER the seeds. Rolls back.
-- =============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
BEGIN;

-- The month the seeded company has books in.
CREATE TEMP TABLE g AS
SELECT '0a000000-0000-4000-8000-000000000001'::uuid AS ug,
       gen_random_uuid() AS ke, gen_random_uuid() AS other,
       (SELECT date_trunc('month', max(posting_date))::date FROM gl_journal
         WHERE tenant_id = '0a000000-0000-4000-8000-000000000001') AS month;
GRANT SELECT ON g TO fcms_app;

INSERT INTO tenant (id, name, country_code, base_currency, default_tz)
SELECT ke, 'Group test Kenya', 'KE', 'KES', 'Africa/Nairobi' FROM g;
INSERT INTO tenant (id, name, country_code, base_currency, default_tz)
SELECT other, 'Group test outsider', 'UG', 'UGX', 'Africa/Kampala' FROM g;

CREATE TEMP TABLE people AS
SELECT gen_random_uuid() AS ug_director, gen_random_uuid() AS ug_auditor,
       gen_random_uuid() AS ug_supervisor, gen_random_uuid() AS other_director,
       gen_random_uuid() AS admin;
GRANT SELECT ON people TO fcms_app;
INSERT INTO staff (id, tenant_id, site_id, employee_no, full_name, role)
SELECT p.ug_director,    g.ug,    NULL::uuid, 'GHO01', 'Group test head office', 'HEAD_OFFICE'::staff_role   FROM g, people p UNION ALL
SELECT p.ug_auditor,     g.ug,    NULL, 'GAUD1', 'Group test auditor',  'AUDITOR'::staff_role    FROM g, people p UNION ALL
SELECT p.ug_supervisor,  g.ug,    (SELECT id FROM site WHERE tenant_id = g.ug AND kind = 'STATION' LIMIT 1),
                                         'GSUP1', 'Group test supervisor', 'SUPERVISOR'::staff_role FROM g, people p UNION ALL
SELECT p.other_director, g.other, NULL, 'GHO02', 'Outsider head office', 'HEAD_OFFICE'   FROM g, people p UNION ALL
SELECT p.admin,          g.ug,    NULL, 'GADM1', 'Platform admin',      'SYSTEM_ADMIN'::staff_role FROM g, people p;

-- The platform administrator makes the group and puts both companies in it.
SELECT set_config('app.staff_id', (SELECT admin::text FROM people), true) \gset
SELECT fn_platform_set_company_group(ug, 'Astro group test', 'USD') FROM g \gset
SELECT fn_platform_set_company_group(ke, 'astro group test', NULL)  FROM g \gset

CREATE FUNCTION pg_temp.as_(p_staff uuid) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('app.staff_id', p_staff::text, true),
         set_config('app.tenant_id', (SELECT tenant_id::text FROM staff WHERE id = p_staff), true);
$$;
CREATE FUNCTION pg_temp.refused(p_sql text, p_code text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE p_code || '%' THEN RAISE EXCEPTION 'GROUP: refused, but with: %', SQLERRM; END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'GROUP: % was not refused', p_sql;
END $$;

SET LOCAL ROLE fcms_app;

\echo '  group: head office reads both companies, each in its own currency'
SELECT pg_temp.as_(ug_director) FROM people \gset
DO $$
DECLARE r record; n int; v_sales numeric; v_stock numeric; v_month date := (SELECT month FROM g);
BEGIN
  SELECT count(*) INTO n FROM fn_group_report(v_month);
  IF n <> 2 THEN RAISE EXCEPTION 'GROUP 1: % companies, not 2', n; END IF;
  SELECT * INTO r FROM fn_group_report(v_month) WHERE currency = 'UGX';
  IF r.reporting_currency <> 'USD' OR r.company IS NULL THEN RAISE EXCEPTION 'GROUP 1: %', row_to_json(r); END IF;

  -- 2  the ledger's own figures (as the owner, past row security, to recompute)
  RESET ROLE;
  SELECT -sum(l.amount) INTO v_sales FROM gl_line l JOIN gl_journal j ON j.id = l.journal_id
    JOIN gl_account a ON a.id = l.account_id
   WHERE j.tenant_id = (SELECT ug FROM g) AND a.code IN ('4000','4010','4020','4090')
     AND j.posting_date BETWEEN v_month AND (v_month + interval '1 month - 1 day')::date;
  SELECT sum(l.amount) INTO v_stock FROM gl_line l JOIN gl_journal j ON j.id = l.journal_id
    JOIN gl_account a ON a.id = l.account_id
   WHERE j.tenant_id = (SELECT ug FROM g) AND a.code = '1200'
     AND j.posting_date <= (v_month + interval '1 month - 1 day')::date;
  SET LOCAL ROLE fcms_app;
  IF r.sales IS DISTINCT FROM round(COALESCE(v_sales, 0), 2) OR r.fuel_stock IS DISTINCT FROM round(COALESCE(v_stock, 0), 2) THEN
    RAISE EXCEPTION 'GROUP 2: sales % vs ledger %, stock % vs ledger %', r.sales, v_sales, r.fuel_stock, v_stock;
  END IF;
  IF COALESCE(v_sales, 0) = 0 THEN RAISE EXCEPTION 'GROUP 2: the seeded month sold nothing: the test proves nothing'; END IF;

  -- 3  no rate yet: NULL, not 0
  IF r.average_rate IS NOT NULL OR r.closing_rate IS NOT NULL THEN
    RAISE EXCEPTION 'GROUP 3: UGX had a rate before one was set: % / %', r.average_rate, r.closing_rate;
  END IF;
  PERFORM fn_group_set_rate('UGX', v_month, 3700, 3650);
  SELECT * INTO r FROM fn_group_report(v_month) WHERE currency = 'UGX';
  IF r.average_rate <> 3700 OR r.closing_rate <> 3650 THEN RAISE EXCEPTION 'GROUP 3: rates came back %/%', r.average_rate, r.closing_rate; END IF;
  IF (SELECT average_rate FROM fn_group_report(v_month) WHERE currency = 'KES') IS NOT NULL THEN
    RAISE EXCEPTION 'GROUP 3: KES has a rate nobody set';
  END IF;
  RAISE NOTICE 'ok  1-3: Uganda sold % UGX in % (the ledger''s), stock % UGX; 3,700 UGX = 1 USD once set, KES still no rate',
    r.sales, to_char(v_month, 'Mon YYYY'), r.fuel_stock;
END $$;

\echo '  group: outsiders, supervisors and auditors'
SELECT pg_temp.as_(other_director) FROM people \gset
SELECT pg_temp.refused(format('SELECT * FROM fn_group_report(%L)', month), 'NOT_IN_A_GROUP') FROM g \gset
SELECT pg_temp.as_(ug_supervisor) FROM people \gset
SELECT pg_temp.refused(format('SELECT * FROM fn_group_report(%L)', month), 'GROUP_NOT_ALLOWED') FROM g \gset
SELECT pg_temp.as_(ug_auditor) FROM people \gset
DO $$ BEGIN
  IF (SELECT count(*) FROM fn_group_report((SELECT month FROM g))) <> 2 THEN RAISE EXCEPTION 'GROUP 5: the auditor cannot read'; END IF;
END $$;
SELECT pg_temp.refused(format('SELECT fn_group_set_rate(''KES'', %L, 0.0345, 0.0350)', month), 'GROUP_NOT_ALLOWED') FROM g \gset

\echo '  group: rates that make no sense are refused'
SELECT pg_temp.as_(ug_director) FROM people \gset
SELECT pg_temp.refused(format('SELECT fn_group_set_rate(''USD'', %L, 1, 1)', month), 'RATE_NOT_NEEDED') FROM g \gset
SELECT pg_temp.refused(format('SELECT fn_group_set_rate(''TZS'', %L, 2500, 2500)', month), 'RATE_NOT_NEEDED') FROM g \gset
SELECT pg_temp.refused(format('SELECT fn_group_set_rate(''KES'', %L, 0, 130)', month), 'RATE_INVALID') FROM g \gset

\echo '  group: the app cannot read the group tables directly'
SELECT pg_temp.refused('SELECT * FROM group_fx_rate', 'permission denied') \gset
SELECT pg_temp.refused('SELECT * FROM company_group', 'permission denied') \gset
DO $$ BEGIN RAISE NOTICE 'ok  4-7: outsider, supervisor refused; auditor reads, cannot set; bad rates refused; tables closed to the app'; END $$;

ROLLBACK;
