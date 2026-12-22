-- =============================================================================
-- FCMS v2 -- 1230_head_office_approves.sql   (Jawan, 22 Dec 2026)
--
-- Head office approves, with no limit for a station: every truck's gain or
-- loss, every stock count's adjustment (and, from 1260 and 1280, every
-- below-floor depot price and every shop write-off). "Head office" is a
-- head office or system administrator, or an accountant or director whose
-- home is the head office (the head office accountant).
--
-- And a close head office makes on a visit is an AUDIT close: its own reason,
-- with who made it on the shift.
-- =============================================================================

ALTER TYPE close_reason ADD VALUE IF NOT EXISTS 'AUDIT';

CREATE OR REPLACE FUNCTION fn_is_head_office(p_staff uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE((
    SELECT s.role::text IN ('HEAD_OFFICE', 'SYSTEM_ADMIN')
        OR (s.role::text IN ('ACCOUNTANT', 'DIRECTOR') AND si.kind = 'HEAD_OFFICE')
      FROM staff s JOIN site si ON si.id = s.site_id
     WHERE s.id = p_staff AND s.is_active), false)
$$;
COMMENT ON FUNCTION fn_is_head_office(uuid) IS
  'Head office for approvals (1230): a head office or system administrator, or an accountant or director based at the head office.';
GRANT EXECUTE ON FUNCTION fn_is_head_office(uuid) TO fcms_app;

-- Approvals move to head office: a station manager keeps what they record,
-- not the sign-off.
DELETE FROM role_permission WHERE role = 'MANAGER' AND permission IN ('delivery.approve', 'stock_count.approve');
INSERT INTO role_permission (role, permission) VALUES
  ('ACCOUNTANT', 'delivery.approve'), ('HEAD_OFFICE', 'stock_count.post')
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION fn_approve_delivery(p_delivery uuid, p_actor uuid, p_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_d delivery%ROWTYPE; v_pct numeric; v_worst numeric; v_note text := NULLIF(btrim(p_note), '');
BEGIN
  SELECT * INTO v_d FROM delivery WHERE id = p_delivery FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'UNKNOWN_DELIVERY: %', p_delivery USING ERRCODE = 'no_data_found';
  END IF;
  IF v_d.status <> 'RECEIVED' THEN
    RAISE EXCEPTION 'DELIVERY_NOT_RECEIVED: delivery % is %, not received. Dip it in first.',
      v_d.delivery_note_no, v_d.status USING ERRCODE = 'check_violation';
  END IF;
  IF v_d.approved_by IS NOT NULL THEN
    RAISE EXCEPTION 'ALREADY_APPROVED: delivery % was approved on %',
      v_d.delivery_note_no, v_d.approved_at USING ERRCODE = 'check_violation';
  END IF;
  IF v_d.received_by = p_actor THEN
    RAISE EXCEPTION 'APPROVE_OWN_RECEIPT: you received delivery %; another manager approves it.',
      v_d.delivery_note_no USING ERRCODE = 'check_violation';
  END IF;
  -- (1230) Head office approves every truck, whatever its size: a station or
  -- depot manager no longer signs off its own deliveries.
  IF NOT fn_is_head_office(p_actor) THEN
    RAISE EXCEPTION 'HEAD_OFFICE_APPROVES: a truck is approved by head office. It waits in head office''s approvals.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT transit_loss_pct INTO v_pct FROM tenant_policy WHERE tenant_id = v_d.tenant_id;
  SELECT max(abs(received_litres - rejected_litres - loaded_litres) / NULLIF(loaded_litres, 0) * 100)
    INTO v_worst FROM delivery_line WHERE delivery_id = p_delivery;
  IF COALESCE(v_worst, 0) > COALESCE(v_pct, 0) AND (v_note IS NULL OR length(v_note) < 10) THEN
    RAISE EXCEPTION 'APPROVAL_NOTE_REQUIRED: delivery % is %%% off its note, beyond the %%% allowed. '
      'Say what was found -- "seal 3 broken, claim raised with transporter".',
      v_d.delivery_note_no, round(v_worst, 2), v_pct USING ERRCODE = 'check_violation';
  END IF;

  UPDATE delivery SET approved_by = p_actor, approved_at = now(), approval_note = v_note
   WHERE id = p_delivery;
  RETURN jsonb_build_object('delivery_id', p_delivery, 'approved_at', now(),
                            'worst_pct', round(COALESCE(v_worst, 0), 4));
END $function$;
