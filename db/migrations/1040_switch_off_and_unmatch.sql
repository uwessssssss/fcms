-- =============================================================================
-- 1040  Two things that needed the server's command line, now on the screens.
--
--   1  Switching a company off (a client that stops paying, or leaves) was an
--      UPDATE typed on the server, and it only stopped new sign-ins: anyone
--      already signed in carried on. The administrator now switches a company
--      off from Companies, with a reason; every session it has ends at once,
--      nobody can sign in, and every record is kept. Switching it on again
--      restores sign-in.
--   2  A bank or wallet match could be undone only through an API no screen
--      called. The reconciliation screen now lists matches and undoes one;
--      a match made by posting a statement line to the books is refused,
--      because undoing it would leave the journal it made behind.
-- =============================================================================

ALTER TABLE tenant ADD COLUMN deactivated_at timestamptz,
                   ADD COLUMN deactivated_by uuid REFERENCES staff(id),
                   ADD COLUMN deactivation_reason text;

GRANT UPDATE (is_active, deactivated_at, deactivated_by, deactivation_reason) ON tenant TO fcms_platform;
GRANT SELECT (id, tenant_id, revoked_at), UPDATE (revoked_at, revoked_by, revoke_reason) ON staff_session TO fcms_platform;

CREATE OR REPLACE FUNCTION fn_platform_set_company_active(p_company uuid, p_active boolean, p_reason text)
RETURNS TABLE(name text, is_active boolean, sessions_ended integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE
  v_actor uuid := NULLIF(current_setting('app.staff_id', true), '')::uuid;
  v_own uuid; v_name text; v_n int := 0;
BEGIN
  PERFORM fn_platform_assert_admin();
  SELECT tenant_id INTO v_own FROM staff WHERE id = v_actor;
  SELECT t.name INTO v_name FROM tenant t WHERE t.id = p_company;
  IF v_name IS NULL THEN
    RAISE EXCEPTION 'COMPANY_NOT_FOUND: no such company' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT p_active THEN
    IF p_company = v_own THEN
      RAISE EXCEPTION 'OWN_COMPANY: you cannot switch off the company you administer from'
        USING ERRCODE = 'check_violation';
    END IF;
    IF p_reason IS NULL OR length(trim(p_reason)) < 3 THEN
      RAISE EXCEPTION 'REASON_REQUIRED: say why the company is being switched off' USING ERRCODE = 'check_violation';
    END IF;
    UPDATE tenant SET is_active = FALSE, deactivated_at = now(), deactivated_by = v_actor,
                      deactivation_reason = trim(p_reason)
     WHERE id = p_company AND is_active;
    UPDATE staff_session SET revoked_at = now(), revoked_by = v_actor,
                             revoke_reason = 'Company switched off: ' || trim(p_reason)
     WHERE tenant_id = p_company AND revoked_at IS NULL;
    GET DIAGNOSTICS v_n = ROW_COUNT;
  ELSE
    UPDATE tenant SET is_active = TRUE, deactivated_at = NULL, deactivated_by = NULL, deactivation_reason = NULL
     WHERE id = p_company AND NOT is_active;
  END IF;
  RETURN QUERY SELECT t.name, t.is_active, v_n FROM tenant t WHERE t.id = p_company;
END $$;
ALTER FUNCTION fn_platform_set_company_active(uuid, boolean, text) OWNER TO fcms_platform;
REVOKE ALL ON FUNCTION fn_platform_set_company_active(uuid, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_platform_set_company_active(uuid, boolean, text) TO fcms_app;

-- The list shows whether a company is off, since when and why.
DROP FUNCTION IF EXISTS fn_platform_companies();
CREATE OR REPLACE FUNCTION fn_platform_companies()
RETURNS TABLE(id uuid, name text, legal_name text, registration_no text, country_code text,
              base_currency text, default_tz text, head_office_id uuid, head_office_name text,
              site_count integer, staff_count integer, is_active boolean, sign_in_code text,
              deactivated_at timestamptz, deactivation_reason text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
BEGIN
  PERFORM fn_platform_assert_admin();
  RETURN QUERY
  SELECT t.id, t.name, t.legal_name, t.registration_no,
         t.country_code::text, t.base_currency::text, t.default_tz, t.head_office_id, ho.name,
         (SELECT count(*) FROM site s
           WHERE s.tenant_id = t.id AND s.kind <> 'HEAD_OFFICE')::int,
         (SELECT count(*) FROM staff st
           WHERE st.tenant_id = t.id AND st.is_active)::int,
         t.is_active, t.sign_in_code, t.deactivated_at, t.deactivation_reason
    FROM tenant t
    LEFT JOIN site ho ON ho.id = t.head_office_id
   ORDER BY t.is_active DESC, t.name;
END $$;
ALTER FUNCTION fn_platform_companies() OWNER TO fcms_platform;
REVOKE ALL ON FUNCTION fn_platform_companies() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_platform_companies() TO fcms_app;

-- ---------------------------------------------------------------------------
-- Undoing a match.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_bank_unmatch(p_match uuid, p_actor uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_kind text;
BEGIN
  SELECT kind INTO v_kind FROM bank_match WHERE id = p_match AND undone_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'UNKNOWN_MATCH: no such match, or it was undone already' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_kind = 'POSTED' THEN
    RAISE EXCEPTION 'MATCH_MADE_A_JOURNAL: this line was posted to the books when it was matched. Reverse that journal in the books instead; undoing the match alone would leave it behind'
      USING ERRCODE = 'check_violation';
  END IF;
  UPDATE bank_match SET undone_at = now(), undone_by = p_actor WHERE id = p_match AND undone_at IS NULL;
END $$;

-- ---------------------------------------------------------------------------
-- The open items under a reconciliation, as at the same day (1030's rule): a
-- match counts only if every line of it is dated by then. Before, the list
-- used "matched at all" while the totals used "matched as at the day", so as
-- at a past day its items did not add up to the totals above them.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_bank_unmatched(p_account uuid, p_as_of date)
RETURNS TABLE(side text, id text, on_date date, amount numeric, description text, reference text)
LANGUAGE sql STABLE AS $$
  WITH allbook AS (SELECT * FROM fn_money_account_book(p_account)),
  whole AS (
    SELECT m.id FROM bank_match m
     WHERE m.money_account_id = p_account AND m.undone_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM bank_match_book mb JOIN allbook b ON b.gl_line_id = mb.gl_line_id
                        WHERE mb.match_id = m.id AND b.on_date > p_as_of)
       AND NOT EXISTS (SELECT 1 FROM bank_match_statement ms JOIN bank_statement_line s ON s.id = ms.line_id
                        WHERE ms.match_id = m.id AND s.txn_date > p_as_of))
  SELECT 'BOOK'::text, b.gl_line_id::text, b.on_date, b.amount, b.memo, b.source
    FROM allbook b
   WHERE b.on_date <= p_as_of
     AND b.gl_line_id NOT IN (SELECT mb.gl_line_id FROM bank_match_book mb WHERE mb.match_id IN (SELECT id FROM whole))
  UNION ALL
  SELECT 'STATEMENT', s.id::text, s.txn_date, s.amount, s.description, s.reference
    FROM bank_statement_line s
   WHERE s.money_account_id = p_account AND s.txn_date <= p_as_of
     AND s.id NOT IN (SELECT ms.line_id FROM bank_match_statement ms WHERE ms.match_id IN (SELECT id FROM whole))
  ORDER BY 3, 1
$$;
