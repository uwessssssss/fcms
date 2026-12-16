-- =============================================================================
-- 1140  A month closed while its controls differ keeps the reason
--       (audit of 16 Dec 2026, item 8).
--
-- A month could be closed with controls differing, behind a browser
-- "are you sure?" -- and nothing recorded why. The API now refuses that
-- unless head office closes it with a written reason (BooksService:
-- it reads the controls as the signed-in user, under the company's row
-- security; this function runs as the ledger, which bypasses it, so the
-- controls cannot be read from in here without mixing companies).
-- The reason is kept with the month, for the auditor.
--
-- Same body as 650, plus p_note. The old two-argument form is dropped, not
-- overloaded: with a defaulted third argument a two-argument call would be
-- ambiguous.
-- =============================================================================
ALTER TABLE gl_period ADD COLUMN IF NOT EXISTS close_note text;

DROP FUNCTION IF EXISTS fn_gl_close_period(date, uuid);
CREATE OR REPLACE FUNCTION fn_gl_close_period(p_month date, p_actor uuid, p_note text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_role staff_role; v_tenant uuid; v_start date := date_trunc('month', p_month)::date; n int;
BEGIN
  PERFORM fn_ledger_actor(p_actor);   -- (650) the actor is the signed-in user, in that company
  SELECT role, tenant_id INTO v_role, v_tenant FROM staff WHERE id = p_actor AND is_active;
  IF v_role IS NULL OR v_role NOT IN ('ACCOUNTANT', 'HEAD_OFFICE', 'DIRECTOR') THEN
    RAISE EXCEPTION 'NOT_AUTHORISED: a month is closed by an accountant or head office' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT count(*) INTO n FROM shift
   WHERE tenant_id = v_tenant AND state IN ('OPEN', 'COUNTING')
     AND business_date >= v_start AND business_date < v_start + interval '1 month';
  IF n > 0 THEN
    RAISE EXCEPTION 'SHIFTS_STILL_OPEN: % shift(s) of that month are not closed yet', n USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM gl_period WHERE tenant_id = v_tenant AND period_start = v_start AND closed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'PERIOD_CLOSED: % is closed already', to_char(v_start, 'Mon YYYY') USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO gl_period (tenant_id, period_start, closed_at, closed_by, close_note)
  VALUES (v_tenant, v_start, now(), p_actor, NULLIF(btrim(p_note), ''))
  ON CONFLICT (tenant_id, period_start) DO UPDATE
     SET closed_at = now(), closed_by = p_actor, close_note = NULLIF(btrim(p_note), '');
END $$;

ALTER FUNCTION fn_gl_close_period(date, uuid, text) OWNER TO fcms_ledger;
ALTER FUNCTION fn_gl_close_period(date, uuid, text) SECURITY DEFINER;
ALTER FUNCTION fn_gl_close_period(date, uuid, text) SET search_path = public, pg_temp;
