-- =============================================================================
-- 1120  Idle sessions end; a temporary password is changed before use
--       (audit of 16 Dec 2026, items 3 and 4).
--
-- A session lasted its full 12 hours whether anyone was using it or not -- a
-- phone left on the counter stayed signed in for the next person to pick up.
-- And a temporary password, issued by head office or a manager, worked
-- across the whole API; only the web screen asked for it to be changed.
--
-- fn_session_check answers, for every request, why the session may not be
-- used, or NULL when it may:
--   SESSION_REVOKED           revoked, expired, or no such session
--   SESSION_IDLE              no request for 30 minutes (last_seen_at is
--                             written at most once a minute, so this is exact
--                             to the minute; background polls do not count)
--   PASSWORD_CHANGE_REQUIRED  the password is still the temporary one: the
--                             API allows only change-password, me and sign-out
-- fn_session_is_live stays for anything that asks only "live or not".
-- =============================================================================
CREATE OR REPLACE FUNCTION fn_session_check(p_session_id uuid) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT CASE
           WHEN s.id IS NULL OR s.revoked_at IS NOT NULL OR s.expires_at <= now() THEN 'SESSION_REVOKED'
           WHEN s.last_seen_at < now() - interval '30 minutes'                    THEN 'SESSION_IDLE'
           WHEN c.must_change                                                    THEN 'PASSWORD_CHANGE_REQUIRED'
         END
    FROM (SELECT 1) one
    LEFT JOIN staff_session s ON s.id = p_session_id
    LEFT JOIN staff_credential c ON c.staff_id = s.staff_id;
$$;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fcms_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION fn_session_check(uuid) TO fcms_app';
  END IF;
END $$;
