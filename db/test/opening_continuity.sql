-- =============================================================================
-- FCMS -- test/opening_continuity.sql
--
-- An opening meter reading is where the nozzle last closed, or says why (1070).
-- The audit of 15 Dec 2026 (probe p2) closed a shift, opened the next with N1
-- typed 500 L above its last close, and closed that: both were accepted, and
-- the 500 L were billed to nobody.
--
--   1  an opening 500 L above the last close, with no reason, is refused
--   2  so is one below it, and one where only the electronic meter moved
--   3  the carried opening (nothing typed) and the exact last close both open
--   4  with a reason, it opens: the reason is kept on the reading and a
--      CRITICAL OPENING_NOT_LAST_CLOSE flag carries both readings
-- Run AFTER the seeds, on the seeded open shift. Rolls back.
-- =============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
BEGIN;
SELECT set_config('app.tenant_id', '0a000000-0000-4000-8000-000000000001', true),
       set_config('app.staff_id', '10000000-0000-4000-8000-000000000003', true) \gset

-- Close the seeded open shift with nothing sold, so every nozzle has a last close.
DO $$
DECLARE v_shf uuid := (SELECT id FROM shift WHERE state = 'OPEN');
BEGIN
  PERFORM fn_close_shift(v_shf, '10000000-0000-4000-8000-000000000003', 'SCHEDULED',
    (SELECT jsonb_agg(jsonb_build_object('assignment_id', na.id, 'is_rollover', false,
              'volume_totalizer', mo.volume_totalizer, 'electronic_totalizer', mo.electronic_totalizer))
       FROM nozzle_assignment na JOIN meter_reading mo ON mo.assignment_id = na.id AND mo.is_opening
      WHERE na.shift_id = v_shf AND na.state = 'ACTIVE'),
    (SELECT jsonb_agg(jsonb_build_object('tank_id', t.id, 'product_litres', fn_book_stock(t.id), 'water_litres', 0))
       FROM tank t WHERE t.site_id = (SELECT site_id FROM shift WHERE id = v_shf) AND t.is_active),
    (SELECT jsonb_agg(jsonb_build_object('attendant_id', w.a, 'cash', 0, 'tenders', '[]'::jsonb))
       FROM (SELECT DISTINCT attendant_id AS a FROM nozzle_assignment WHERE shift_id = v_shf
             UNION SELECT attendant_id FROM cash_drop WHERE shift_id = v_shf AND voided_at IS NULL) w));
END $$;

-- Open the next shift with N1 typed as given; every other nozzle carried.
CREATE FUNCTION pg_temp.open_with(p_manual numeric, p_elec numeric, p_reason text) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE v_site uuid := '0b000000-0000-4000-8000-000000000001';
BEGIN
  RETURN fn_open_shift(v_site, 'NIGHT', '10000000-0000-4000-8000-000000000003',
    (SELECT jsonb_agg(jsonb_build_object('tank_id', t.id, 'product_litres', fn_book_stock(t.id), 'water_litres', 0))
       FROM tank t WHERE t.site_id = v_site AND t.is_active),
    (SELECT jsonb_agg(jsonb_build_object('nozzle_id', n.id,
              'attendant_id', (SELECT id FROM staff WHERE site_id = v_site AND role = 'ATTENDANT' AND is_active ORDER BY employee_no LIMIT 1),
              'volume_totalizer', CASE WHEN n.code = 'N1' THEN p_manual END,
              'electronic_totalizer', CASE WHEN n.code = 'N1' THEN p_elec END,
              'opening_reason', CASE WHEN n.code = 'N1' THEN p_reason END))
       FROM nozzle n WHERE n.site_id = v_site AND n.is_active
        AND EXISTS (SELECT 1 FROM meter_reading mr WHERE mr.nozzle_id = n.id AND NOT mr.is_opening)),
    NULL, (SELECT business_date + 1 FROM shift WHERE site_id = v_site ORDER BY opened_at DESC LIMIT 1));
END $$;

CREATE FUNCTION pg_temp.refused(p_sql text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'OPENING_NOT_LAST_CLOSE%' THEN
      RAISE EXCEPTION 'CONTINUITY: refused, but with: %', SQLERRM;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'CONTINUITY: % was accepted', p_sql;
END $$;

CREATE TEMP TABLE last_n1 AS
SELECT mr.volume_totalizer AS m, mr.electronic_totalizer AS e
  FROM meter_reading mr JOIN nozzle n ON n.id = mr.nozzle_id
 WHERE n.code = 'N1' AND n.site_id = '0b000000-0000-4000-8000-000000000001' AND NOT mr.is_opening
 ORDER BY mr.captured_at DESC, mr.id DESC LIMIT 1;

\echo '  continuity: 500 L above, below, or on the electronic meter alone, with no reason: refused'
SELECT pg_temp.refused(format('SELECT pg_temp.open_with(%s, %s, NULL)', m + 500, e + 500)) FROM last_n1 \gset
SELECT pg_temp.refused(format('SELECT pg_temp.open_with(%s, %s, NULL)', m - 500, e - 500)) FROM last_n1 \gset
SELECT pg_temp.refused(format('SELECT pg_temp.open_with(%s, %s, NULL)', m, e + 500)) FROM last_n1 \gset

\echo '  continuity: carried, or typed exactly at the last close: opens'
DO $$
DECLARE v uuid;
BEGIN
  BEGIN
    v := pg_temp.open_with(NULL, NULL, NULL);
    RAISE EXCEPTION 'rollback' USING ERRCODE = 'P0001';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'rollback' THEN RAISE; END IF;
  END;
  BEGIN
    v := pg_temp.open_with((SELECT m FROM last_n1), (SELECT e FROM last_n1), NULL);
    RAISE EXCEPTION 'rollback' USING ERRCODE = 'P0001';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'rollback' THEN RAISE; END IF;
  END;
END $$;

\echo '  continuity: with a reason it opens, keeps the reason, and flags the manager'
DO $$
DECLARE v uuid; f exception_flag%ROWTYPE;
BEGIN
  v := pg_temp.open_with((SELECT m + 500 FROM last_n1), (SELECT e + 500 FROM last_n1), 'Meter replaced by the pump technician');
  IF (SELECT mr.difference_reason FROM meter_reading mr JOIN nozzle n ON n.id = mr.nozzle_id
       WHERE mr.shift_id = v AND mr.is_opening AND n.code = 'N1') IS DISTINCT FROM 'Meter replaced by the pump technician' THEN
    RAISE EXCEPTION 'CONTINUITY: the reason was not kept on the opening reading';
  END IF;
  SELECT * INTO f FROM exception_flag WHERE shift_id = v AND code = 'OPENING_NOT_LAST_CLOSE';
  IF f.id IS NULL OR f.level <> 'CRITICAL' OR (f.detail->>'litres')::numeric <> 500
     OR (f.detail->>'nozzle') <> 'N1' OR (f.detail->>'last_close')::numeric <> (SELECT m FROM last_n1) THEN
    RAISE EXCEPTION 'CONTINUITY: the flag is %', row_to_json(f);
  END IF;
  RAISE NOTICE 'ok  N1 opened 500 L past its last close only with a reason, flagged CRITICAL: %', f.detail->>'reason';
END $$;

ROLLBACK;
