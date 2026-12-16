-- =============================================================================
-- 1100  Who may clear an exception flag (audit of 16 Dec 2026, item 1).
--
-- Any holder of exception.resolve -- supervisors included -- could clear any
-- flag, CRITICAL or not, including one raised about their own entry: SUP02
-- opened N1 500 L past its last close with a reason, then cleared the CRITICAL
-- OPENING_NOT_LAST_CLOSE flag meant for the manager (1070). That flag is the
-- only control left on such a reason.
--
-- Now, in the database, whatever screen or call clears it:
--   * a CRITICAL flag is cleared only by a manager, an accountant, head
--     office or the platform administrator;
--   * nobody clears a flag on a shift they opened or closed: the flag is
--     about their entries (FLAG_OWN_ENTRY).
-- A supervisor still clears an ordinary warning on someone else's shift.
--
-- One rule, said once: fn_flag_resolve_refusal gives the reason a person may
-- not clear a flag (NULL: they may). The trigger enforces it; the flag list
-- sends it to the screen, which shows it in place of the form.
-- =============================================================================
CREATE OR REPLACE FUNCTION fn_flag_resolve_refusal(p_flag bigint, p_actor uuid) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT CASE
           WHEN p_actor IS NULL THEN
             'FLAG_RESOLVER_MISSING: a flag is cleared by a named person.'
           WHEN f.shift_id IS NOT NULL AND p_actor IN (sh.opened_by, sh.closed_by) THEN
             'FLAG_OWN_ENTRY: this flag is about a shift you opened or closed. Another supervisor, or a manager, clears it.'
           WHEN f.level = 'CRITICAL'
                AND NOT EXISTS (SELECT 1 FROM staff st
                                 WHERE st.id = p_actor
                                   AND st.role IN ('MANAGER', 'ACCOUNTANT', 'HEAD_OFFICE', 'SYSTEM_ADMIN')) THEN
             'FLAG_CRITICAL_ROLE: a CRITICAL flag is cleared by a manager, an accountant or head office.'
         END
    FROM exception_flag f
    LEFT JOIN shift sh ON sh.id = f.shift_id
   WHERE f.id = p_flag;
$$;

CREATE OR REPLACE FUNCTION trg_exception_flag_resolver() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v_refusal text;
BEGIN
  IF NEW.resolved_at IS NULL OR OLD.resolved_at IS NOT NULL THEN
    RETURN NEW;                       -- not the moment it is cleared
  END IF;
  v_refusal := fn_flag_resolve_refusal(NEW.id, NEW.resolved_by);
  IF v_refusal IS NOT NULL THEN
    RAISE EXCEPTION '%', v_refusal USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS exception_flag_resolver ON exception_flag;
CREATE TRIGGER exception_flag_resolver
  BEFORE UPDATE OF resolved_at, resolved_by ON exception_flag
  FOR EACH ROW EXECUTE FUNCTION trg_exception_flag_resolver();

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fcms_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION fn_flag_resolve_refusal(bigint, uuid) TO fcms_app';
  END IF;
END $$;
