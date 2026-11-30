-- =============================================================================
-- FCMS v2 -- test/rounding.sql
--
-- Less than the currency's smallest unit is rounding, not a shortage (790).
-- A shift whose litres leave cents in what is owed: the first attendant hands
-- in the whole shillings and owes nothing; the next hands in a shilling less
-- and is short. Run AFTER the three seeds, on the seeded open shift. Rolls back.
-- =============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
BEGIN;
SELECT set_config('app.tenant_id', '0a000000-0000-4000-8000-000000000001', true),
       set_config('app.staff_id', '10000000-0000-4000-8000-000000000003', true) \gset

-- Close the open shift: every active nozzle sells 100.337 L (cents in what is
-- owed at a whole-hundred price); p_cash says what each attendant hands in.
CREATE FUNCTION pg_temp.close_with(p_cash jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_shf uuid := (SELECT id FROM shift WHERE state = 'OPEN');
BEGIN
  RETURN fn_close_shift(v_shf, '10000000-0000-4000-8000-000000000003', 'SCHEDULED',
    (SELECT jsonb_agg(jsonb_build_object(
        'assignment_id', na.id, 'is_rollover', false,
        'volume_totalizer', mo.volume_totalizer + 100.337,
        'electronic_totalizer', mo.electronic_totalizer + 100.337))
       FROM nozzle_assignment na JOIN meter_reading mo ON mo.assignment_id = na.id AND mo.is_opening
      WHERE na.shift_id = v_shf AND na.state = 'ACTIVE'),
    (SELECT jsonb_agg(jsonb_build_object('tank_id', t.id, 'product_litres',
              round(fn_book_stock(t.id) - 100.337 * (SELECT count(*) FROM nozzle n2 JOIN nozzle_assignment a2 ON a2.nozzle_id = n2.id
                                            WHERE a2.shift_id = v_shf AND a2.state = 'ACTIVE' AND n2.tank_id = t.id), 3),
              'water_litres', 0))
       FROM tank t WHERE t.site_id = (SELECT site_id FROM shift WHERE id = v_shf) AND t.is_active),
    (SELECT jsonb_agg(jsonb_build_object('attendant_id', w.staff_id,
              'cash', COALESCE((p_cash->(w.staff_id::text)->>'cash')::numeric, 0), 'tenders', '[]'::jsonb,
              'shortage_reason', p_cash->(w.staff_id::text)->>'reason'))
       FROM (SELECT DISTINCT attendant_id AS staff_id FROM nozzle_assignment WHERE shift_id = v_shf
             UNION SELECT attendant_id FROM cash_drop WHERE shift_id = v_shf AND voided_at IS NULL) w));
END $$;

DO $$
DECLARE v_shf uuid := (SELECT id FROM shift WHERE state = 'OPEN');
        v_owed jsonb; v_cash jsonb := '{}'; r record; i int := 0;
        v_first uuid; v_second uuid; v_frac numeric; v_short numeric; v_round numeric;
BEGIN
  -- What each attendant owes in cash: a preview close with no cash handed in.
  BEGIN
    PERFORM set_config('fcms.close_preview', 'on', true);
    PERFORM pg_temp.close_with('{}');
    SELECT jsonb_object_agg(staff_id::text, shortage_raised) INTO v_owed
      FROM v_cash_up_position WHERE shift_id = v_shf;
    RAISE EXCEPTION 'PREVIEW_DONE';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'PREVIEW_DONE' THEN RAISE; END IF;
  END;
  PERFORM set_config('fcms.close_preview', 'off', true);

  -- The first hands in the whole shillings; the next a shilling less, with a reason.
  FOR r IN SELECT key::uuid AS staff, value::numeric AS owed FROM jsonb_each_text(v_owed) ORDER BY key LOOP
    i := i + 1;
    IF i = 1 THEN
      v_first := r.staff; v_frac := r.owed - floor(r.owed);
      v_cash := v_cash || jsonb_build_object(r.staff::text, jsonb_build_object('cash', floor(r.owed)));
    ELSIF i = 2 THEN
      v_second := r.staff;
      v_cash := v_cash || jsonb_build_object(r.staff::text, jsonb_build_object('cash', floor(r.owed) - 1,
                                                                              'reason', 'test: a shilling short'));
    ELSE
      v_cash := v_cash || jsonb_build_object(r.staff::text, jsonb_build_object('cash', r.owed));
    END IF;
  END LOOP;
  IF v_second IS NULL THEN RAISE EXCEPTION 'FAIL rounding: the seeded shift needs two attendants'; END IF;
  IF v_frac = 0 THEN RAISE EXCEPTION 'FAIL rounding: the test shift left no cents to round (setup)'; END IF;

  -- Over by the cents: the first hands in the next whole shilling up. Rounding
  -- the other way, still against no one (a subtransaction, rolled back).
  BEGIN
    PERFORM pg_temp.close_with(v_cash || jsonb_build_object(v_first::text,
              jsonb_build_object('cash', floor((v_owed->>(v_first::text))::numeric) + 1)));
    SELECT COALESCE(-sum(amount), 0) INTO v_round FROM money_movement
     WHERE shift_id = v_shf AND staff_id = v_first AND settlement = 'ROUNDING';
    IF EXISTS (SELECT 1 FROM money_movement WHERE shift_id = v_shf AND staff_id = v_first AND settlement IN ('OVERAGE', 'SHORTAGE')) THEN
      RAISE EXCEPTION 'FAIL rounding: % over became an overage', 1 - v_frac;
    END IF;
    IF v_round <> v_frac - 1 THEN
      RAISE EXCEPTION 'FAIL rounding: over by %, rounding should be %, not %', 1 - v_frac, v_frac - 1, v_round;
    END IF;
    RAISE EXCEPTION 'OVER_DONE';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'OVER_DONE' THEN RAISE; END IF;
  END;

  PERFORM pg_temp.close_with(v_cash);

  SELECT COALESCE(sum(amount), 0) INTO v_short FROM staff_shortage WHERE shift_id = v_shf AND staff_id = v_first;
  SELECT COALESCE(-sum(amount), 0) INTO v_round FROM money_movement
   WHERE shift_id = v_shf AND staff_id = v_first AND settlement = 'ROUNDING';
  IF v_short <> 0 THEN
    RAISE EXCEPTION 'FAIL rounding: % cents left over became a shortage of %', v_frac, v_short;
  END IF;
  IF v_round <> v_frac THEN
    RAISE EXCEPTION 'FAIL rounding: % cents should settle as rounding, not %', v_frac, v_round;
  END IF;
  SELECT COALESCE(sum(amount), 0) INTO v_short FROM staff_shortage WHERE shift_id = v_shf AND staff_id = v_second;
  IF v_short < 1 THEN
    RAISE EXCEPTION 'FAIL rounding: a shilling short was not a shortage (%)', v_short;
  END IF;
  RAISE NOTICE 'PASS  rounding: % cents short or % over settle as rounding against no one; a shilling short is a shortage of %', v_frac, 1 - v_frac, v_short;
END $$;
ROLLBACK;
