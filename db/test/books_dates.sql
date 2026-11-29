-- =============================================================================
-- FCMS v2 -- test/books_dates.sql
--
-- The books count a day as the station does (760):
--   * a shift's journal is dated by the shift's business date, though a night
--     shift closes the next morning;
--   * anything else by the business day it happened in (day_starts_at), so a
--     02:00 expense is the previous day's;
--   * a closed month hands on to the next open month.
-- Run after the seeds. Rolls back.
-- =============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
BEGIN;
SET LOCAL timezone = 'Africa/Kampala';

-- A night shift of 31 January 2031 at the seed station, closed next morning.
INSERT INTO shift (tenant_id, site_id, business_date, label, state, opened_at, opened_by, closed_at, closed_reason)
SELECT s.tenant_id, s.id, DATE '2031-01-31', 'NIGHT', 'DECLARED',
       TIMESTAMPTZ '2031-01-31 18:00+03', st.id, TIMESTAMPTZ '2031-02-01 06:40+03', 'SCHEDULED'
  FROM site s JOIN staff st ON st.tenant_id = s.tenant_id AND st.role = 'SUPERVISOR'
 WHERE s.kind = 'STATION' ORDER BY s.name, st.employee_no LIMIT 1;

DO $$
DECLARE sh shift; d date; e date; f date;
BEGIN
  SELECT * INTO sh FROM shift WHERE business_date = DATE '2031-01-31' AND label = 'NIGHT';

  SELECT posting_date INTO d FROM gl_journal WHERE id = fn_gl_post(sh.tenant_id, sh.site_id, 'shift', sh.id::text,
           sh.closed_at, 'test night shift', '[{"code":"1010","amount":100},{"code":"4000","amount":-100}]'::jsonb);
  IF d <> DATE '2031-01-31' THEN
    RAISE EXCEPTION 'FAIL books dates: a night shift of 31 Jan closed 1 Feb 06:40 is dated %, not 2031-01-31', d;
  END IF;

  -- 02:00 on 1 February is still 31 January's business day (day starts 06:00).
  SELECT posting_date INTO e FROM gl_journal WHERE id = fn_gl_post(sh.tenant_id, sh.site_id, 'expense', gen_random_uuid()::text,
           TIMESTAMPTZ '2031-02-01 02:00+03', 'test 2am expense', '[{"code":"1010","amount":-50},{"code":"4000","amount":50}]'::jsonb);
  IF e <> DATE '2031-01-31' THEN
    RAISE EXCEPTION 'FAIL books dates: an event at 02:00 on 1 Feb is dated %, not the business day 2031-01-31', e;
  END IF;

  -- January closed: the next one for January goes to February.
  INSERT INTO gl_period (tenant_id, period_start, closed_at) VALUES (sh.tenant_id, DATE '2031-01-01', now())
  ON CONFLICT (tenant_id, period_start) DO UPDATE SET closed_at = now();
  SELECT posting_date INTO f FROM gl_journal WHERE id = fn_gl_post(sh.tenant_id, sh.site_id, 'expense', gen_random_uuid()::text,
           TIMESTAMPTZ '2031-01-31 12:00+03', 'test late entry', '[{"code":"1010","amount":-20},{"code":"4000","amount":20}]'::jsonb);
  IF f <> DATE '2031-02-01' THEN
    RAISE EXCEPTION 'FAIL books dates: an entry for closed January is dated %, not 2031-02-01', f;
  END IF;

  RAISE NOTICE 'PASS  books dates: night shift on its business date; 02:00 on the day before; closed month hands on';
END $$;
ROLLBACK;
