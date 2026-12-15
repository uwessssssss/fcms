-- =============================================================================
-- 1070  An opening meter reading is where the nozzle last closed, or says why.
--
-- The open-shift screen asked the supervisor to type each opening reading and
-- checked only that it was 0 or more; fn_open_shift let the typed value win
-- over the carried one. A reading typed 500 L above the last close opened and
-- closed without a word: the 500 L were billed to no attendant and surfaced
-- only as a STOCK_VARIANCE on the tank (audit, 15 Dec 2026, probe p2). The
-- offline audit (tools/audit/shift_math.sql, M4) caught it; the app did not.
--
-- Now an opening that differs from the nozzle's last close, on either meter,
-- is refused (OPENING_NOT_LAST_CLOSE) unless the roster row gives
-- opening_reason. With a reason it opens, the reason is kept on the reading,
-- and a CRITICAL flag puts both readings in front of the manager. A nozzle
-- that has never closed has nothing to continue from and is not checked.
--
-- fn_open_shift as in 830, re-issued whole; the changed lines are marked 1070.
-- =============================================================================
CREATE OR REPLACE FUNCTION fn_open_shift(
  p_site_id uuid, p_label text, p_actor uuid,
  p_opening_dips jsonb DEFAULT '[]'::jsonb,
  p_roster jsonb DEFAULT '[]'::jsonb,
  p_predecessor uuid DEFAULT NULL,
  p_business_date date DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  v_tenant uuid; v_shift uuid; v_date date; v_seg int := 1;
  v_row jsonb; v_dip bigint; v_gross numeric; v_water numeric;
  v_missing text[]; v_prev_reading numeric;
  v_prev_elec numeric; v_typed numeric; v_typed_e numeric; v_reason text; v_code text;
BEGIN
  SELECT tenant_id INTO v_tenant FROM site WHERE id = p_site_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'UNKNOWN_SITE: %', p_site_id USING ERRCODE='no_data_found';
  END IF;

  PERFORM 1 FROM site WHERE id = p_site_id FOR UPDATE;   -- serialise openers

  v_date := COALESCE(p_business_date, fn_business_date(p_site_id, now()));

  IF p_predecessor IS NOT NULL THEN
    SELECT segment + 1, business_date INTO v_seg, v_date
      FROM shift WHERE id = p_predecessor;
  END IF;
  -- (830) A second DAY (or NIGHT) shift on one business date, not continuing
  -- the first, met it on the unique key and failed with a raw database error:
  -- most often a day shift opened before the site's business day has turned.
  -- Say so. (A continuation -- a price change, a handover -- has a predecessor.)
  IF p_predecessor IS NULL AND EXISTS (
       SELECT 1 FROM shift WHERE site_id = p_site_id AND business_date = v_date AND label = p_label) THEN
    RAISE EXCEPTION 'SHIFT_ALREADY_RAN: a % shift has already run on % at this station. Its business day turns at %; open the next one from then, or ask an administrator to change that hour.',
      lower(p_label), v_date, (SELECT to_char(day_starts_at, 'HH24:MI') FROM site WHERE id = p_site_id)
      USING ERRCODE = 'check_violation';
  END IF;

  -- Every active tank needs an opening dip. A shift that starts without knowing
  -- what is in the ground cannot produce a variance worth reading.
  SELECT array_agg(t.code ORDER BY t.code) INTO v_missing
    FROM tank t WHERE t.site_id = p_site_id AND t.is_active
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_opening_dips) d
                      WHERE (d->>'tank_id')::uuid = t.id);
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'MISSING_OPENING_DIPS: tank(s) %', array_to_string(v_missing, ', ')
      USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO shift (tenant_id, site_id, business_date, label, segment,
                     predecessor_id, state, opened_at, opened_by)
  VALUES (v_tenant, p_site_id, v_date, p_label, v_seg, p_predecessor,
          'OPEN', now(), p_actor)
  RETURNING id INTO v_shift;

  PERFORM fn_capture_shift_prices(v_shift);

  FOR v_row IN SELECT * FROM jsonb_array_elements(p_opening_dips)
  LOOP
    -- Litres if they were given, converted from millimetres if not.
    v_gross := fn_dip_litres((v_row->>'tank_id')::uuid, v_row);
    v_water := fn_water_litres((v_row->>'tank_id')::uuid, v_row);

    INSERT INTO dip_reading (tenant_id, site_id, tank_id, shift_id, context,
      dip_mm, water_dip_mm, gross_litres, water_litres, product_litres,
      temperature_c, photo_url, evidence, recorded_by, captured_at, idempotency_key)
    VALUES (v_tenant, p_site_id, (v_row->>'tank_id')::uuid, v_shift, 'SHIFT_OPEN',
      NULLIF(v_row->>'dip_mm','')::numeric,
      NULLIF(v_row->>'water_dip_mm','')::numeric,
      v_gross, v_water, v_gross - v_water,
      (v_row->>'temperature_c')::numeric, NULLIF(v_row->>'photo_url',''),
      CASE WHEN COALESCE(v_row->>'photo_url','') <> '' THEN 'PRESENT' ELSE 'PENDING' END::evidence_state,
      p_actor, COALESCE((v_row->>'captured_at')::timestamptz, now()),
      v_row->>'idempotency_key');
  END LOOP;

  -- Roster: assign nozzles, and carry each nozzle's last closing reading
  -- forward as this assignment's opening. Re-keying an opening reading is how
  -- litres get invented; the meter does not reset between shifts.
  FOR v_row IN SELECT * FROM jsonb_array_elements(p_roster)
  LOOP
    DECLARE v_assign uuid; v_nozzle uuid := (v_row->>'nozzle_id')::uuid;
    BEGIN
      INSERT INTO nozzle_assignment (tenant_id, site_id, shift_id, nozzle_id,
                                     attendant_id, assigned_by)
      VALUES (v_tenant, p_site_id, v_shift, v_nozzle,
              (v_row->>'attendant_id')::uuid, p_actor)
      RETURNING id INTO v_assign;

      SELECT mr.volume_totalizer, mr.electronic_totalizer INTO v_prev_reading, v_prev_elec
        FROM meter_reading mr WHERE mr.nozzle_id = v_nozzle AND NOT mr.is_opening
       ORDER BY mr.captured_at DESC, mr.id DESC LIMIT 1;

      -- (1070) A typed opening that is not where the nozzle last closed. The
      -- litres between were billed to nobody: they surfaced only later as an
      -- unexplained tank variance (audit, 15 Dec 2026). Refused without a
      -- reason; with one (a meter replaced or repaired), accepted and put in
      -- front of the manager, CRITICAL, with both readings.
      v_typed   := NULLIF(v_row->>'volume_totalizer', '')::numeric;
      v_typed_e := NULLIF(v_row->>'electronic_totalizer', '')::numeric;
      v_reason  := NULLIF(btrim(COALESCE(v_row->>'opening_reason', '')), '');
      IF v_prev_reading IS NOT NULL
         AND ((v_typed IS NOT NULL AND v_typed <> v_prev_reading)
           OR (v_typed_e IS NOT NULL AND v_prev_elec IS NOT NULL AND v_typed_e <> v_prev_elec)) THEN
        SELECT code INTO v_code FROM nozzle WHERE id = v_nozzle;
        IF v_reason IS NULL THEN
          RAISE EXCEPTION 'OPENING_NOT_LAST_CLOSE: % closed at % (electronic %) and the opening typed is % (electronic %). A meter does not move between shifts: open on the last close, or say why it moved (a meter replaced or repaired).',
            v_code, v_prev_reading, COALESCE(v_prev_elec::text, 'not read'),
            COALESCE(v_typed, v_prev_reading), COALESCE(v_typed_e::text, 'carried')
            USING ERRCODE = 'check_violation';
        END IF;
        INSERT INTO exception_flag (tenant_id, site_id, shift_id, entity, entity_id, code, level, detail)
        VALUES (v_tenant, p_site_id, v_shift, 'nozzle', v_nozzle, 'OPENING_NOT_LAST_CLOSE', 'CRITICAL',
                jsonb_build_object('nozzle', v_code, 'last_close', v_prev_reading, 'opening', COALESCE(v_typed, v_prev_reading),
                                   'last_close_electronic', v_prev_elec, 'opening_electronic', v_typed_e,
                                   'litres', COALESCE(v_typed, v_prev_reading) - v_prev_reading, 'reason', v_reason));
      END IF;

      INSERT INTO meter_reading (tenant_id, site_id, nozzle_id, shift_id,
        assignment_id, is_opening, source, volume_totalizer, electronic_totalizer,
        photo_url, evidence, recorded_by, captured_at, difference_reason)
      VALUES (v_tenant, p_site_id, v_nozzle, v_shift, v_assign, TRUE,
        COALESCE((v_row->>'source')::reading_source,'MANUAL'),
        COALESCE((v_row->>'volume_totalizer')::numeric, v_prev_reading, 0),
        (v_row->>'electronic_totalizer')::numeric,
        NULLIF(v_row->>'photo_url',''),
        CASE WHEN COALESCE(v_row->>'photo_url','') <> '' THEN 'PRESENT' ELSE 'PENDING' END::evidence_state,
        p_actor, COALESCE((v_row->>'captured_at')::timestamptz, now()), v_reason);
    END;
  END LOOP;

  RETURN v_shift;
END $$;
