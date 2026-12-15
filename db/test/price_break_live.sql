-- =============================================================================
-- FCMS -- test/price_break_live.sql
--
-- A price change while a shift is OPEN: the case a station meets whenever the
-- price moves during trading. No test took this path (integrity.sql changes a
-- price with no shift open; the simulator changes prices between shifts), and
-- it failed every time (audit, 15 Dec 2026):
--   1   the change was marked EXECUTED with shift_closed_id set and
--       shift_opened_id still empty, which executed_change_broke_a_shift
--       refuses: the whole close rolled back;
--   1b  the successor's opening dips were passed on in millimetres only, while
--       the screen and API send litres: DIP_MISSING.
--
-- On the seeded open shift (PMS 5,180, AGO 4,990), every nozzle sells 100 L,
-- PMS goes to 5,240, dips are given in LITRES, as the screen sends them. Then:
--   a  the call returns broke_shift, the old shift and the new one
--   b  the old shift closed for PRICE_CHANGE, at the old price
--   c  the new shift is open at the new PMS price; AGO is untouched
--   d  every nozzle opens the new shift where it closed the old
--   e  the change is EXECUTED, naming both shifts
--   f  the old shift's sales are billed at the old price: 100 L x 5,180 a PMS nozzle
-- then tools/audit/shift_math.sql recomputes every closed shift (check-all.sh).
-- Run AFTER the seeds. Rolls back.
-- =============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
BEGIN;
SELECT set_config('app.tenant_id', '0a000000-0000-4000-8000-000000000001', true),
       set_config('app.staff_id', '10000000-0000-4000-8000-000000000003', true) \gset

CREATE TEMP TABLE pb AS
SELECT s.id AS old_shift, s.site_id,
       (SELECT p.id FROM product p WHERE p.code = 'PMS' AND p.tenant_id = s.tenant_id) AS pms,
       (SELECT p.id FROM product p WHERE p.code = 'AGO' AND p.tenant_id = s.tenant_id) AS ago,
       NULL::uuid AS change_id, NULL::jsonb AS result
  FROM shift s WHERE s.state = 'OPEN';

DO $$
DECLARE v pb%ROWTYPE;
BEGIN
  SELECT * INTO v FROM pb;
  IF v.old_shift IS NULL THEN RAISE EXCEPTION 'PRICE BREAK: the seeds left no open shift'; END IF;
  IF (SELECT unit_price FROM shift_price WHERE shift_id = v.old_shift AND product_id = v.pms) <> 5180 THEN
    RAISE EXCEPTION 'PRICE BREAK: the seeded shift sells PMS at %, not 5,180',
      (SELECT unit_price FROM shift_price WHERE shift_id = v.old_shift AND product_id = v.pms);
  END IF;
  -- One pending change per product: the seeds may hold this very one.
  UPDATE price_change SET new_price = 5240, effective_from = LEAST(effective_from, now())
   WHERE site_id = v.site_id AND product_id = v.pms AND status = 'PENDING'
  RETURNING id INTO v.change_id;
  IF v.change_id IS NULL THEN
    INSERT INTO price_change (tenant_id, site_id, product_id, old_price, new_price, effective_from,
                              source, directive_ref, status, authorised_by)
    SELECT tenant_id, v.site_id, v.pms, 5180, 5240, now(), 'OMC_DIRECTIVE', 'Test notice', 'PENDING',
           '10000000-0000-4000-8000-000000000001'
      FROM site WHERE id = v.site_id
    RETURNING id INTO v.change_id;
  END IF;
  UPDATE pb SET change_id = v.change_id;
END $$;

\echo '  price break: a change while the shift is open closes it and reopens it'
UPDATE pb SET result = fn_execute_price_break(
  pb.change_id, '10000000-0000-4000-8000-000000000003',
  -- every active nozzle sells 100 L on both meters
  (SELECT jsonb_agg(jsonb_build_object(
      'assignment_id', na.id, 'is_rollover', false,
      'volume_totalizer', mo.volume_totalizer + 100,
      'electronic_totalizer', mo.electronic_totalizer + 100))
     FROM nozzle_assignment na JOIN meter_reading mo ON mo.assignment_id = na.id AND mo.is_opening
    WHERE na.shift_id = pb.old_shift AND na.state = 'ACTIVE'),
  -- dips in LITRES, as the screen and the API send them: the book less what was sold
  (SELECT jsonb_agg(jsonb_build_object('tank_id', t.id, 'water_litres', 0,
            'product_litres', fn_book_stock(t.id) - 100 * (SELECT count(*) FROM nozzle n2
                                JOIN nozzle_assignment a2 ON a2.nozzle_id = n2.id
                               WHERE a2.shift_id = pb.old_shift AND a2.state = 'ACTIVE' AND n2.tank_id = t.id)))
     FROM tank t WHERE t.site_id = pb.site_id AND t.is_active),
  (SELECT jsonb_agg(jsonb_build_object('attendant_id', w.staff_id, 'cash', 0, 'tenders', '[]'::jsonb,
                                       'shortage_reason', 'Price break test'))
     FROM (SELECT DISTINCT attendant_id AS staff_id FROM nozzle_assignment WHERE shift_id = pb.old_shift
           UNION SELECT attendant_id FROM cash_drop WHERE shift_id = pb.old_shift AND voided_at IS NULL) w),
  -- the same people on the same nozzles, opening where they close
  (SELECT jsonb_agg(jsonb_build_object('nozzle_id', na.nozzle_id, 'attendant_id', na.attendant_id,
                                       'volume_totalizer', mo.volume_totalizer + 100,
                                       'electronic_totalizer', mo.electronic_totalizer + 100))
     FROM nozzle_assignment na JOIN meter_reading mo ON mo.assignment_id = na.id AND mo.is_opening
    WHERE na.shift_id = pb.old_shift AND na.state = 'ACTIVE'));

DO $$
DECLARE v pb%ROWTYPE; v_new uuid; v_bad int; v_owed numeric; v_want numeric;
BEGIN
  SELECT * INTO v FROM pb;
  v_new := (v.result->>'shift_opened')::uuid;

  -- a
  IF NOT (v.result->>'broke_shift')::boolean OR (v.result->>'shift_closed')::uuid <> v.old_shift OR v_new IS NULL THEN
    RAISE EXCEPTION 'PRICE BREAK a: returned %', v.result;
  END IF;
  -- b
  IF (SELECT state FROM shift WHERE id = v.old_shift) NOT IN ('DECLARED', 'APPROVED', 'POSTED')
     OR (SELECT closed_reason FROM shift WHERE id = v.old_shift) <> 'PRICE_CHANGE' THEN
    RAISE EXCEPTION 'PRICE BREAK b: the old shift is %, closed for %',
      (SELECT state FROM shift WHERE id = v.old_shift), (SELECT closed_reason FROM shift WHERE id = v.old_shift);
  END IF;
  IF (SELECT unit_price FROM shift_price WHERE shift_id = v.old_shift AND product_id = v.pms) <> 5180 THEN
    RAISE EXCEPTION 'PRICE BREAK b: the old shift''s PMS price became %',
      (SELECT unit_price FROM shift_price WHERE shift_id = v.old_shift AND product_id = v.pms);
  END IF;
  -- c
  IF (SELECT state FROM shift WHERE id = v_new) <> 'OPEN'
     OR (SELECT unit_price FROM shift_price WHERE shift_id = v_new AND product_id = v.pms) IS DISTINCT FROM 5240
     OR (SELECT unit_price FROM shift_price WHERE shift_id = v_new AND product_id = v.ago) IS DISTINCT FROM 4990 THEN
    RAISE EXCEPTION 'PRICE BREAK c: the new shift is %, PMS at %, AGO at %',
      (SELECT state FROM shift WHERE id = v_new),
      (SELECT unit_price FROM shift_price WHERE shift_id = v_new AND product_id = v.pms),
      (SELECT unit_price FROM shift_price WHERE shift_id = v_new AND product_id = v.ago);
  END IF;
  -- d
  SELECT count(*) INTO v_bad
    FROM meter_reading mc
    JOIN nozzle_assignment na ON na.id = mc.assignment_id AND na.shift_id = v.old_shift
   WHERE NOT mc.is_opening
     AND NOT EXISTS (SELECT 1 FROM meter_reading mo
                      WHERE mo.shift_id = v_new AND mo.is_opening AND mo.nozzle_id = mc.nozzle_id
                        AND mo.volume_totalizer = mc.volume_totalizer
                        AND mo.electronic_totalizer IS NOT DISTINCT FROM mc.electronic_totalizer);
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'PRICE BREAK d: % nozzle(s) did not open the new shift where they closed the old', v_bad;
  END IF;
  -- e
  IF (SELECT status FROM price_change WHERE id = v.change_id) <> 'EXECUTED'
     OR (SELECT shift_closed_id FROM price_change WHERE id = v.change_id) <> v.old_shift
     OR (SELECT shift_opened_id FROM price_change WHERE id = v.change_id) <> v_new
     OR (SELECT no_shift_to_break FROM price_change WHERE id = v.change_id) THEN
    RAISE EXCEPTION 'PRICE BREAK e: the change is %', (SELECT row_to_json(pc) FROM price_change pc WHERE id = v.change_id);
  END IF;
  -- f
  SELECT COALESCE(sum(md.litres * md.unit_price), 0) INTO v_owed
    FROM metered_disposition md JOIN meter_event me ON me.id = md.meter_event_id
    JOIN nozzle n ON n.id = me.nozzle_id JOIN tank t ON t.id = n.tank_id
   WHERE me.shift_id = v.old_shift AND md.kind = 'SALE' AND t.product_id = v.pms;
  v_want := 100 * 5180 * (SELECT count(*) FROM nozzle_assignment na JOIN nozzle n ON n.id = na.nozzle_id
                            JOIN tank t ON t.id = n.tank_id
                           WHERE na.shift_id = v.old_shift AND na.state <> 'CANCELLED' AND t.product_id = v.pms);
  IF v_owed <> v_want THEN
    RAISE EXCEPTION 'PRICE BREAK f: the old shift''s PMS sold for %, not % (100 L a nozzle at 5,180)', v_owed, v_want;
  END IF;
  RAISE NOTICE 'ok  closed at 5,180 (PMS sold for %), reopened at 5,240, every nozzle where it closed', v_owed;
END $$;

\echo '  price break: every closed shift still recomputes from its readings'
\set strict 1
\i tools/audit/shift_math.sql

ROLLBACK;
