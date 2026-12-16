-- =============================================================================
-- FCMS -- test/close_note.sql   (1140; audit of 16 Dec 2026, item 8)
--
-- A books month could be closed while its controls differed, behind a
-- browser "are you sure?". The API now refuses it unless head office closes
-- it with a written reason (it reads the controls under the company's own
-- row security, which this function, running as the ledger, cannot).
-- The database keeps that reason with the closed month:
--   1  a close with a note stores it on the month
--   2  the two-argument close (the simulator, older tests) still works, no note
-- Run AFTER the seeds. Rolls back.
-- =============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
BEGIN;
SELECT set_config('app.tenant_id', '0a000000-0000-4000-8000-000000000001', true) \gset
SELECT set_config('app.staff_id', '10000000-0000-4000-8000-0000000000a1', true) \gset

DO $$
DECLARE
  ho  uuid := '10000000-0000-4000-8000-0000000000a1';
  m1 date := (date_trunc('month', current_date) - interval '30 months')::date;
  m2 date := (date_trunc('month', current_date) - interval '29 months')::date;
  note text;
BEGIN
  PERFORM fn_gl_close_period(m1, ho, 'Fuel payable differs by the October freight invoice, posted in November');
  SELECT close_note INTO note FROM gl_period WHERE tenant_id = '0a000000-0000-4000-8000-000000000001' AND period_start = m1;
  IF note IS DISTINCT FROM 'Fuel payable differs by the October freight invoice, posted in November' THEN
    RAISE EXCEPTION 'CLOSE 1: the reason was not kept (got %)', note;
  END IF;
  PERFORM fn_gl_close_period(m2, ho);
  IF NOT EXISTS (SELECT 1 FROM gl_period WHERE tenant_id = '0a000000-0000-4000-8000-000000000001'
                    AND period_start = m2 AND closed_at IS NOT NULL AND close_note IS NULL) THEN
    RAISE EXCEPTION 'CLOSE 2: the two-argument close did not close the month';
  END IF;
  RAISE NOTICE 'ok  1-2: a month closed with a reason keeps it; the plain close still works';
END $$;

ROLLBACK;
