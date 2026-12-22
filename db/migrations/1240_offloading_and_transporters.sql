-- =============================================================================
-- FCMS v2 -- 1240_offloading_and_transporters.sql   (Jawan, 22 Dec 2026)
--
-- The offloading report (the truck statement) shows, for each tank a truck
-- offloaded into -- each compartment -- at a station or a depot: the dip
-- before, the dip after, sold during the offload, the note at 20 C, the
-- EXPECTED reading after (new), received, gain or loss.
--
-- A truck's shortage is owed by its transporter (810: booked at receipt to
-- 1180). Once head office approves the truck, it is a deduction to take off
-- the transporter's next payment. Head office records how each is cleared:
--   DEDUCTED   taken off a payment to the transporter (Dr 2050 contra, the
--              amount the payment is reduced by)
--   PAID       the transporter paid it (Dr 1010 bank)
--   WAIVED     forgiven (Dr 5110 transit gains and losses)
-- and v_transporter_balance shows, by transporter, what approved trucks owe,
-- what is cleared and what is left to deduct.
-- =============================================================================

CREATE OR REPLACE VIEW v_truck_statement WITH (security_invoker = true) AS
 SELECT dl.id AS delivery_line_id,
    d.id AS delivery_id,
    d.tenant_id,
    d.site_id,
    si.name AS site_name,
    (si.kind)::text AS site_kind,
    fn_business_date(d.site_id, COALESCE(d.decant_ended_at, d.arrived_at)) AS delivered_on,
    COALESCE(NULLIF(upper(regexp_replace(d.truck_reg, '\s+'::text, ''::text, 'g'::text)), ''::text), 'NO PLATE'::text) AS truck_reg,
    COALESCE(tr.name, NULLIF(d.transporter, ''::text), 'Not named'::text) AS transporter,
    d.driver_name,
    d.delivery_note_no,
    su.name AS supplier_name,
    p.code AS product_code,
    t.code AS tank_code,
    dl.loaded_litres AS at20_litres,
    b.product_litres AS dip_before_litres,
    a.product_litres AS dip_after_litres,
    dl.sold_during_decant AS sold_during_litres,
    (dl.received_litres - dl.rejected_litres) AS received_litres,
    GREATEST(((dl.received_litres - dl.rejected_litres) - dl.loaded_litres), (0)::numeric) AS gain_litres,
    GREATEST((dl.loaded_litres - (dl.received_litres - dl.rejected_litres)), (0)::numeric) AS loss_litres,
    dl.unit_cost,
    round((GREATEST((dl.loaded_litres - (dl.received_litres - dl.rejected_litres)), (0)::numeric) * COALESCE(dl.unit_cost, (0)::numeric)), 2) AS loss_value,
    d.transporter_id,
    dl.tank_id,
    d.approved_at,
    ap.full_name AS approved_by_name,
    d.approval_note,
    -- (1240) What the tank should read once the truck is in: the dip before,
    -- plus the note's quantity at 20 C, less what was sold while it offloaded.
    round(b.product_litres + dl.loaded_litres - dl.sold_during_decant, 3) AS expected_after_litres,
    d.approved_by
   FROM (((((((((delivery_line dl
     JOIN delivery d ON (((d.id = dl.delivery_id) AND (d.status = 'RECEIVED'::text))))
     JOIN site si ON ((si.id = d.site_id)))
     JOIN tank t ON ((t.id = dl.tank_id)))
     JOIN product p ON ((p.id = dl.product_id)))
     LEFT JOIN transporter tr ON ((tr.id = d.transporter_id)))
     LEFT JOIN supplier su ON ((su.id = d.supplier_id)))
     LEFT JOIN dip_reading b ON ((b.id = dl.dip_before_id)))
     LEFT JOIN dip_reading a ON ((a.id = dl.dip_after_id)))
     LEFT JOIN staff ap ON ((ap.id = d.approved_by)));

CREATE TABLE IF NOT EXISTS transporter_settlement (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  transporter_id uuid NOT NULL REFERENCES transporter(id),
  method        text NOT NULL CHECK (method IN ('DEDUCTED', 'PAID', 'WAIVED')),
  amount        numeric(16,2) NOT NULL CHECK (amount > 0),
  reference     text NOT NULL CHECK (length(btrim(reference)) >= 3),
  note          text,
  recorded_by   uuid NOT NULL REFERENCES staff(id),
  recorded_at   timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE transporter_settlement IS
  'How a transporter''s debt for short trucks is cleared (1240): deducted from a payment, paid, or waived. Head office records it.';
ALTER TABLE transporter_settlement ENABLE ROW LEVEL SECURITY;
ALTER TABLE transporter_settlement FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS transporter_settlement_tenant_isolation ON transporter_settlement;
CREATE POLICY transporter_settlement_tenant_isolation ON transporter_settlement
  USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant());
GRANT SELECT, INSERT ON transporter_settlement TO fcms_app;
GRANT SELECT ON transporter_settlement TO fcms_readonly, fcms_ledger;

CREATE OR REPLACE VIEW v_transporter_balance WITH (security_invoker = true) AS
  WITH owed AS (
    SELECT ts.transporter_id, ts.transporter AS name,
           SUM(ts.loss_value) FILTER (WHERE ts.approved_at IS NOT NULL) AS approved,
           SUM(ts.loss_value) FILTER (WHERE ts.approved_at IS NULL) AS awaiting_approval,
           count(*) FILTER (WHERE ts.loss_value > 0 AND ts.approved_at IS NOT NULL) AS short_trucks
      FROM v_truck_statement ts
     WHERE ts.transporter_id IS NOT NULL AND ts.loss_value > 0
     GROUP BY ts.transporter_id, ts.transporter),
  cleared AS (
    SELECT transporter_id, SUM(amount) AS cleared,
           SUM(amount) FILTER (WHERE method = 'DEDUCTED') AS deducted,
           SUM(amount) FILTER (WHERE method = 'PAID') AS paid,
           SUM(amount) FILTER (WHERE method = 'WAIVED') AS waived
      FROM transporter_settlement GROUP BY transporter_id)
  SELECT t.id AS transporter_id, t.tenant_id, t.name,
         COALESCE(o.approved, 0) AS owed_approved,
         COALESCE(o.awaiting_approval, 0) AS awaiting_approval,
         COALESCE(o.short_trucks, 0) AS short_trucks,
         COALESCE(c.deducted, 0) AS deducted, COALESCE(c.paid, 0) AS paid, COALESCE(c.waived, 0) AS waived,
         COALESCE(o.approved, 0) - COALESCE(c.cleared, 0) AS to_deduct
    FROM transporter t
    LEFT JOIN owed o ON o.transporter_id = t.id
    LEFT JOIN cleared c ON c.transporter_id = t.id
   WHERE o.transporter_id IS NOT NULL OR c.transporter_id IS NOT NULL;
GRANT SELECT ON v_transporter_balance TO fcms_app, fcms_readonly, fcms_ledger;

-- Clear part or all of a transporter's approved debt. Head office only; never
-- more than is left to deduct.
CREATE OR REPLACE FUNCTION fn_settle_transporter(p_transporter uuid, p_method text, p_amount numeric,
                                                 p_reference text, p_note text, p_actor uuid)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_left numeric; v_id uuid; v_tenant uuid; v_site uuid; v_code text;
BEGIN
  IF NOT fn_is_head_office(p_actor) THEN
    RAISE EXCEPTION 'HEAD_OFFICE_APPROVES: a transporter deduction is recorded by head office.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT tenant_id INTO v_tenant FROM transporter WHERE id = p_transporter;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'UNKNOWN_TRANSPORTER: %', p_transporter USING ERRCODE = 'no_data_found';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'INVALID_AMOUNT: a deduction is more than zero.' USING ERRCODE = 'check_violation';
  END IF;
  SELECT to_deduct INTO v_left FROM v_transporter_balance WHERE transporter_id = p_transporter;
  IF p_amount > COALESCE(v_left, 0) + 0.004 THEN
    RAISE EXCEPTION 'MORE_THAN_OWED: % is left to deduct from this transporter; % was entered.',
      COALESCE(v_left, 0), p_amount USING ERRCODE = 'check_violation';
  END IF;
  v_code := CASE p_method WHEN 'DEDUCTED' THEN '2050' WHEN 'PAID' THEN '1010' WHEN 'WAIVED' THEN '5110' END;
  IF v_code IS NULL THEN
    RAISE EXCEPTION 'INVALID_METHOD: DEDUCTED, PAID or WAIVED.' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO transporter_settlement (tenant_id, transporter_id, method, amount, reference, note, recorded_by)
  VALUES (v_tenant, p_transporter, p_method, round(p_amount, 2), btrim(p_reference), NULLIF(btrim(p_note), ''), p_actor)
  RETURNING id INTO v_id;
  PERFORM fn_gl_post_transporter_settlement(v_id);
  RETURN v_id;
END $$;

-- The ledger is written only by its posters (fcms_ledger); the app cannot call
-- fn_gl_post. This one reads the settlement it posts, so it cannot be used to
-- post anything else.
CREATE OR REPLACE FUNCTION fn_gl_post_transporter_settlement(p_id uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t transporter_settlement%ROWTYPE; v_code text; v_site uuid;
BEGIN
  SELECT * INTO t FROM transporter_settlement WHERE id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_code := CASE t.method WHEN 'DEDUCTED' THEN '2050' WHEN 'PAID' THEN '1010' ELSE '5110' END;
  SELECT site_id INTO v_site FROM staff WHERE id = t.recorded_by;
  RETURN fn_gl_post(t.tenant_id, v_site, 'transporter_settlement', t.id::text, t.recorded_at,
    'Transporter ' || (SELECT name FROM transporter WHERE id = t.transporter_id) || ': short trucks ' || lower(t.method) || ' (' || t.reference || ')',
    jsonb_build_array(
      jsonb_build_object('code', v_code, 'amount', t.amount, 'memo', t.method || ' ' || t.reference),
      jsonb_build_object('code', '1180', 'amount', -t.amount, 'memo', 'Short trucks cleared')),
    t.recorded_by, NULL);
END $$;
ALTER FUNCTION fn_gl_post_transporter_settlement(uuid) OWNER TO fcms_ledger;
