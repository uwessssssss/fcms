-- =============================================================================
-- 1060  A price change while a shift is open completes.
--
-- It never had (audit, 15 Dec 2026; db/test/price_break_live.sql):
--   1   the change was marked EXECUTED with shift_closed_id set and
--       shift_opened_id still empty -- executed_change_broke_a_shift refuses
--       exactly that, immediately, so the whole close rolled back and the
--       Close shift screen's price-change button always failed;
--   1b  the successor's opening dips were passed on as millimetres only,
--       while the screen and the API send litres: DIP_MISSING.
--
-- Now: the change stays PENDING through the close. Opening the successor
-- executes it (fn_capture_shift_prices, 560: a change due when a shift opens
-- takes effect then) and stamps the NEW price onto the new shift, as before.
-- Then one UPDATE names both shifts, so the change is never EXECUTED without
-- them. The dips are passed on whole: litres and millimetres.
--
-- fn_execute_price_break as in 400, re-issued whole (PL/pgSQL cannot patch a
-- function body); the changed lines are marked 1060.
-- =============================================================================
CREATE OR REPLACE FUNCTION fn_execute_price_break(
  p_price_change_id uuid, p_actor uuid,
  p_readings jsonb, p_dips jsonb, p_cashups jsonb, p_next_roster jsonb
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_pc price_change%ROWTYPE; v_live uuid; v_next uuid; v_closed jsonb;
BEGIN
  SELECT * INTO v_pc FROM price_change WHERE id = p_price_change_id FOR UPDATE;
  IF v_pc.status <> 'PENDING' THEN
    RAISE EXCEPTION 'PRICE_NOT_PENDING: change is %', v_pc.status USING ERRCODE='check_violation';
  END IF;

  PERFORM 1 FROM site WHERE id = v_pc.site_id FOR UPDATE;

  -- Executed EARLY: the new price took effect NOW, when the pumps changed. A
  -- change scheduled for 18:00 and executed at 17:58 kept effective_from at
  -- 18:00, so the segment opened at 17:58 captured the OLD price -- and the
  -- change, marked executed, never came due again. The pumps showed the new
  -- price for the whole segment while attendants were billed at the old one:
  -- on a price cut, every attendant charged a shortage on every litre (400).
  -- Executed late is already right: the old segment sold at the old price.
  IF v_pc.effective_from > now() THEN
    UPDATE price_change SET effective_from = now() WHERE id = p_price_change_id;
    v_pc.effective_from := now();
  END IF;

  SELECT id INTO v_live FROM shift
   WHERE site_id = v_pc.site_id AND state IN ('OPEN','COUNTING');

  IF v_live IS NULL THEN
    -- Station closed: nothing to cut, and the schema says so explicitly rather
    -- than leaving the executed change with dangling shift references.
    UPDATE price_change SET status='EXECUTED', executed_at=now(), no_shift_to_break=TRUE
     WHERE id = p_price_change_id;
    RETURN jsonb_build_object('executed', TRUE, 'broke_shift', FALSE);
  END IF;

  -- The old shift closes at the old price: its prices were stamped when it opened.
  v_closed := fn_close_shift(v_live, p_actor, 'PRICE_CHANGE',
                             p_readings, p_dips, p_cashups);

  -- (1060) The change is still PENDING here. Opening the successor executes
  -- it and stamps the new price onto the new shift (fn_capture_shift_prices).
  -- (1060) The dips pass on whole: the screen sends litres; dip_mm alone
  -- raised DIP_MISSING.
  v_next := fn_open_shift(v_pc.site_id,
              (SELECT label FROM shift WHERE id = v_live),
              p_actor,
              (SELECT jsonb_agg(jsonb_build_object('tank_id',        d->>'tank_id',
                                                   'product_litres', d->>'product_litres',
                                                   'water_litres',   d->>'water_litres',
                                                   'dip_mm',         d->>'dip_mm',
                                                   'water_dip_mm',   d->>'water_dip_mm'))
                 FROM jsonb_array_elements(p_dips) d),
              p_next_roster, v_live);

  -- (1060) One UPDATE: never EXECUTED without both shifts. The open marked it
  -- no_shift_to_break (it found no shift to cut, because this function had
  -- just closed it); it did break one, so that is put right here.
  UPDATE price_change
     SET status = 'EXECUTED', executed_at = COALESCE(executed_at, now()),
         shift_closed_id = v_live, shift_opened_id = v_next, no_shift_to_break = FALSE
   WHERE id = p_price_change_id;

  IF (SELECT unit_price FROM shift_price WHERE shift_id = v_next AND product_id = v_pc.product_id)
       IS DISTINCT FROM v_pc.new_price THEN
    RAISE EXCEPTION 'PRICE_NOT_CAPTURED: the new shift opened at %, not the new price %',
      (SELECT unit_price FROM shift_price WHERE shift_id = v_next AND product_id = v_pc.product_id),
      v_pc.new_price USING ERRCODE = 'check_violation';
  END IF;

  RETURN jsonb_build_object('executed', TRUE, 'broke_shift', TRUE,
    'shift_closed', v_live, 'shift_opened', v_next, 'close', v_closed);
END $$;
