-- =============================================================================
-- FCMS v2 -- 1250_depot_transfers_and_daily_close.sql   (Jawan, 22 Dec 2026)
--
-- Depot to station transfers:
--   * what reached the station is recorded beside what left the depot. Less
--     is a loss on the way: it needs a reason and posts to transit gains and
--     losses (5110). The depot's tank goes down by what was sent, the
--     station's up by what arrived; nothing is counted twice and in transit
--     (2200) nets to nil.
--   * depot staff record them (the API lets a depot's managers and
--     supervisors send from their own depot), not only head office.
-- The depot closes every 24 hours: a depot shift open for more than a day
-- takes no more loads or transfers until it is closed with its dips.
-- =============================================================================

ALTER TABLE stock_transfer ADD COLUMN IF NOT EXISTS received_litres numeric(12,3);
ALTER TABLE stock_transfer ADD COLUMN IF NOT EXISTS loss_reason text;
UPDATE stock_transfer SET received_litres = litres WHERE received_litres IS NULL;
COMMENT ON COLUMN stock_transfer.received_litres IS 'What reached the receiving tank (1250); litres is what left the sending tank.';

-- The depot's open shift, if it has been open for more than 24 hours, stops
-- the depot until it is closed. Opened at 06:00 yesterday, closed by 06:00 today.
CREATE OR REPLACE FUNCTION fn_require_depot_shift_current(p_site uuid) RETURNS void
LANGUAGE plpgsql STABLE AS $$
DECLARE v_kind site_kind; v_opened timestamptz; v_label text;
BEGIN
  SELECT kind INTO v_kind FROM site WHERE id = p_site;
  IF v_kind IS DISTINCT FROM 'DEPOT' THEN RETURN; END IF;
  SELECT opened_at, label INTO v_opened, v_label FROM shift
   WHERE site_id = p_site AND state IN ('OPEN', 'COUNTING') ORDER BY opened_at LIMIT 1;
  IF v_opened IS NOT NULL AND v_opened < now() - interval '24 hours' THEN
    RAISE EXCEPTION 'DEPOT_SHIFT_OVERDUE: the depot''s % shift opened % hours ago. The depot closes every 24 hours: close it with its dips, then open the next.',
      v_label, floor(date_part('epoch', now() - v_opened) / 3600) USING ERRCODE = 'check_violation';
  END IF;
END $$;

DROP FUNCTION IF EXISTS fn_transfer_stock(text, uuid, uuid, numeric, uuid, text, timestamptz);

CREATE OR REPLACE FUNCTION fn_transfer_stock(p_reference text, p_from_tank uuid, p_to_tank uuid, p_litres numeric, p_actor uuid, p_truck_reg text DEFAULT NULL::text, p_moved_at timestamp with time zone DEFAULT now(),
  p_received_litres numeric DEFAULT NULL, p_loss_reason text DEFAULT NULL)
 RETURNS uuid
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_from tank%ROWTYPE; v_to tank%ROWTYPE;
  v_cost numeric; v_id uuid; v_available numeric;
  v_recv numeric := COALESCE(p_received_litres, p_litres); v_reason text := NULLIF(btrim(p_loss_reason), '');
BEGIN
  SELECT * INTO v_from FROM tank WHERE id = p_from_tank;
  SELECT * INTO v_to   FROM tank WHERE id = p_to_tank;

  IF v_from.id IS NULL OR v_to.id IS NULL THEN
    RAISE EXCEPTION 'UNKNOWN_TANK' USING ERRCODE = 'no_data_found';
  END IF;

  IF v_from.product_id <> v_to.product_id THEN
    RAISE EXCEPTION
      'PRODUCT_MISMATCH: cannot move fuel from a % tank into a % tank.',
      (SELECT code FROM product WHERE id = v_from.product_id),
      (SELECT code FROM product WHERE id = v_to.product_id)
      USING ERRCODE = 'check_violation';
  END IF;

  -- Dead stock cannot be pumped out, so it is not available to move.
  v_available := fn_book_stock(p_from_tank) - v_from.dead_stock;
  IF p_litres > v_available THEN
    RAISE EXCEPTION
      'NOT_ENOUGH_TO_MOVE: % holds % sellable litres; % were requested.',
      v_from.code, round(v_available, 1), p_litres
      USING ERRCODE = 'check_violation';
  END IF;

  -- (1250) What reached the receiving tank. Less than was sent is a loss on
  -- the way: it needs a reason, and is posted to transit gains and losses.
  IF v_recv < 0 OR v_recv > p_litres THEN
    RAISE EXCEPTION 'INVALID_RECEIVED: % L received of % L sent. Received is between 0 and what was sent.',
      v_recv, p_litres USING ERRCODE = 'check_violation';
  END IF;
  IF v_recv < p_litres AND (v_reason IS NULL OR length(v_reason) < 5) THEN
    RAISE EXCEPTION 'TRANSFER_LOSS_NEEDS_REASON: % L sent, % L received: say what happened to the % L.',
      p_litres, v_recv, p_litres - v_recv USING ERRCODE = 'check_violation';
  END IF;
  -- (1250) The depot closes every 24 hours: nothing leaves an overdue depot.
  PERFORM fn_require_depot_shift_current(v_from.site_id);

  IF fn_book_stock(p_to_tank) + v_recv > v_to.safe_fill THEN
    RAISE EXCEPTION
      'WOULD_OVERFILL: % would exceed its safe fill of % litres.',
      v_to.code, v_to.safe_fill
      USING ERRCODE = 'check_violation';
  END IF;

  -- At cost. Transferring at anything else invents a margin inside the
  -- business and makes both halves of the report wrong.
  -- (540) The receiving station is charged what the fuel cost. An unknown cost
  -- was silently 0, which made the transfer free and the station's margin on it
  -- the whole selling price.
  v_cost := fn_weighted_avg_cost(p_from_tank);
  IF v_cost IS NULL OR v_cost <= 0 THEN
    RAISE EXCEPTION 'NO_COST_BASIS: the sending tank has no recorded cost, so this '
      'fuel cannot be valued. Record its opening balance or a delivery with a cost first.'
      USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO stock_transfer (tenant_id, reference, from_site_id, from_tank_id,
                              to_site_id, to_tank_id, product_id, litres,
                              unit_cost, truck_reg, moved_at, recorded_by,
                              received_litres, loss_reason)
  VALUES (v_from.tenant_id, p_reference, v_from.site_id, p_from_tank,
          v_to.site_id, p_to_tank, v_from.product_id, p_litres,
          v_cost, p_truck_reg, p_moved_at, p_actor,
          v_recv, v_reason)
  RETURNING id INTO v_id;

  INSERT INTO fuel_movement (tenant_id, site_id, tank_id, product_id, kind,
                             litres, signed_litres, unit_cost, stock_transfer_id,
                             occurred_at, recorded_by)
  VALUES (v_from.tenant_id, v_from.site_id, p_from_tank, v_from.product_id,
          'BULK_OUT', p_litres, -p_litres, v_cost, v_id, p_moved_at, p_actor),
         (v_to.tenant_id, v_to.site_id, p_to_tank, v_to.product_id,
          'BULK_IN', v_recv, v_recv, v_cost, v_id, p_moved_at, p_actor);

  -- (1250) The litres lost on the way: out of what is in transit (2200) at the
  -- receiving site, into transit gains and losses (5110), at cost.
  IF v_recv < p_litres THEN
    PERFORM fn_gl_post_stock_transfer_loss(v_id);
  END IF;

  RETURN v_id;
END $function$;

-- The poster for a loss on the way (the app cannot call fn_gl_post itself).
CREATE OR REPLACE FUNCTION fn_gl_post_stock_transfer_loss(p_id uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t stock_transfer%ROWTYPE; v_l numeric;
BEGIN
  SELECT * INTO t FROM stock_transfer WHERE id = p_id;
  IF NOT FOUND OR t.received_litres IS NULL OR t.received_litres >= t.litres THEN RETURN NULL; END IF;
  v_l := t.litres - t.received_litres;
  RETURN fn_gl_post(t.tenant_id, t.to_site_id, 'stock_transfer_loss', t.id::text, t.moved_at,
    'Transfer ' || t.reference || ': ' || v_l || ' L lost on the way (' || COALESCE(t.loss_reason, '') || ')',
    jsonb_build_array(
      jsonb_build_object('code', '5110', 'amount', round(v_l * t.unit_cost, 2), 'product_id', t.product_id,
                         'memo', 'Lost on the way: ' || v_l || ' L'),
      jsonb_build_object('code', '2200', 'amount', -round(v_l * t.unit_cost, 2), 'memo', 'Transfer ' || t.reference || ' loss')),
    t.recorded_by, NULL);
END $$;
ALTER FUNCTION fn_gl_post_stock_transfer_loss(uuid) OWNER TO fcms_ledger;
