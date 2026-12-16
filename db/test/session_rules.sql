-- =============================================================================
-- FCMS -- test/session_rules.sql   (1120; audit of 16 Dec 2026, items 3 and 4)
--
-- A session lasted 12 hours whether used or not, and a temporary password
-- worked across the whole API without ever being changed. fn_session_check
-- answers, for each request, why a session may not be used (NULL: it may):
--   1  a session in use is fine
--   2  30 minutes without a request ends it (SESSION_IDLE)
--   3  a revoked or expired session is ended (SESSION_REVOKED)
--   4  a temporary password not yet changed: PASSWORD_CHANGE_REQUIRED
--      (the API then allows only change-password, me and sign-out)
-- Run AFTER the seeds. Rolls back.
-- =============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
BEGIN;
SELECT set_config('app.tenant_id', '0a000000-0000-4000-8000-000000000001', true) \gset

DO $$
DECLARE
  sup01 uuid := '10000000-0000-4000-8000-000000000002';
  s uuid;
  got text;
BEGIN
  INSERT INTO staff_session (tenant_id, staff_id, expires_at)
  VALUES ('0a000000-0000-4000-8000-000000000001', sup01, now() + interval '12 hours') RETURNING id INTO s;
  INSERT INTO staff_credential (staff_id, is_operator, password_hash, must_change)
  VALUES (sup01, true, 'x', false)
  ON CONFLICT (staff_id) DO UPDATE SET must_change = false;

  got := fn_session_check(s);
  IF got IS NOT NULL THEN RAISE EXCEPTION 'SESSION 1: a session in use was refused: %', got; END IF;

  UPDATE staff_session SET last_seen_at = now() - interval '31 minutes' WHERE id = s;
  got := fn_session_check(s);
  IF got IS DISTINCT FROM 'SESSION_IDLE' THEN RAISE EXCEPTION 'SESSION 2: 31 minutes idle gave %', got; END IF;
  UPDATE staff_session SET last_seen_at = now() - interval '29 minutes' WHERE id = s;
  IF fn_session_check(s) IS NOT NULL THEN RAISE EXCEPTION 'SESSION 2: 29 minutes idle was refused'; END IF;
  RAISE NOTICE 'ok  1-2: a session in use is live; 30 minutes without a request ends it';

  UPDATE staff_session SET issued_at = now() - interval '13 hours', expires_at = now() - interval '1 second' WHERE id = s;
  IF fn_session_check(s) IS DISTINCT FROM 'SESSION_REVOKED' THEN RAISE EXCEPTION 'SESSION 3: expired not ended'; END IF;
  UPDATE staff_session SET expires_at = now() + interval '1 hour', revoked_at = now(), revoke_reason = 'Signed out' WHERE id = s;
  IF fn_session_check(s) IS DISTINCT FROM 'SESSION_REVOKED' THEN RAISE EXCEPTION 'SESSION 3: revoked not ended'; END IF;
  IF fn_session_check(gen_random_uuid()) IS DISTINCT FROM 'SESSION_REVOKED' THEN RAISE EXCEPTION 'SESSION 3: unknown session not ended'; END IF;

  UPDATE staff_session SET revoked_at = NULL, last_seen_at = now() WHERE id = s;
  UPDATE staff_credential SET must_change = true WHERE staff_id = sup01;
  got := fn_session_check(s);
  IF got IS DISTINCT FROM 'PASSWORD_CHANGE_REQUIRED' THEN RAISE EXCEPTION 'SESSION 4: temporary password gave %', got; END IF;
  RAISE NOTICE 'ok  3-4: expired, revoked and unknown sessions are ended; a temporary password must be changed first';
END $$;

ROLLBACK;
