-- =============================================================================
-- 1220: a tank gain or loss past the litres tolerance needs an explanation to
-- close; it is posted as a stock gain or loss and charged to no one.
-- Run AFTER the three seeds, on the seeded open shift. Rolls back.
-- =============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
BEGIN;
SET LOCAL ROLE fcms_app;   -- the app's own login: proves the ledger postings work for it
SELECT set_config('app.tenant_id', '0a000000-0000-4000-8000-000000000001', true),
       set_config('app.staff_id', '10000000-0000-4000-8000-000000000003', true) \gset

-- Close the open shift: every active nozzle sells 100 L; the first tank is
-- dipped p_short litres below what that leaves; every attendant hands in
-- nothing (so each is short, with a reason).
CREATE FUNCTION pg_temp.close_it(p_short numeric, p_tank_reason text)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_shf uuid := (SELECT id FROM shift WHERE state = 'OPEN');
        v_tank uuid := (SELECT t.id FROM tank t JOIN shift s ON s.site_id = t.site_id
                         WHERE s.state = 'OPEN' AND t.is_active ORDER BY t.code LIMIT 1);
BEGIN
  RETURN fn_close_shift(v_shf, '10000000-0000-4000-8000-000000000003', 'SCHEDULED',
    (SELECT jsonb_agg(jsonb_build_object('assignment_id', na.id, 'is_rollover', false,
        'volume_totalizer', mo.volume_totalizer + 100, 'electronic_totalizer', mo.electronic_totalizer + 100))
       FROM nozzle_assignment na JOIN meter_reading mo ON mo.assignment_id = na.id AND mo.is_opening
      WHERE na.shift_id = v_shf AND na.state = 'ACTIVE'),
    (SELECT jsonb_agg(jsonb_build_object('tank_id', t.id, 'water_litres', 0,
              'product_litres', fn_book_stock(t.id) - 100 * (SELECT count(*) FROM nozzle n2 JOIN nozzle_assignment a2 ON a2.nozzle_id = n2.id
                                            WHERE a2.shift_id = v_shf AND a2.state = 'ACTIVE' AND n2.tank_id = t.id)
                                - CASE WHEN t.id = v_tank THEN p_short ELSE 0 END,
              'variance_reason', CASE WHEN t.id = v_tank THEN p_tank_reason END))
       FROM tank t WHERE t.site_id = (SELECT site_id FROM shift WHERE id = v_shf) AND t.is_active),
    (SELECT jsonb_agg(jsonb_build_object('attendant_id', w.staff_id, 'cash', 0, 'tenders', '[]'::jsonb,
                                         'shortage_reason', 'test: handed in nothing'))
       FROM (SELECT DISTINCT attendant_id AS staff_id FROM nozzle_assignment WHERE shift_id = v_shf
             UNION SELECT attendant_id FROM cash_drop WHERE shift_id = v_shf AND voided_at IS NULL) w));
END $$;

DO $$
DECLARE v_tol numeric := (SELECT shift_variance_litres FROM tenant_policy WHERE tenant_id = '0a000000-0000-4000-8000-000000000001');
        v_shf uuid := (SELECT id FROM shift WHERE state = 'OPEN');
        v_tank uuid := (SELECT t.id FROM tank t JOIN shift s ON s.site_id = t.site_id
                         WHERE s.state = 'OPEN' AND t.is_active ORDER BY t.code LIMIT 1);
        v_err text; v_exact numeric; v_owed numeric; v_flag jsonb; v_5100 numeric;
BEGIN
  -- What the attendants owe when every tank dips exactly to its book (rolled back).
  BEGIN
    PERFORM pg_temp.close_it(0, NULL);
    SELECT COALESCE(SUM(amount), 0) INTO v_exact FROM staff_shortage WHERE shift_id = v_shf;
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'rollback';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE '  tank loss: attendants owe % with exact dips', v_exact;

  -- 1. (tolerance + 20) L short, no explanation: refused.
  BEGIN
    PERFORM pg_temp.close_it(v_tol + 20, NULL);
    RAISE EXCEPTION 'FAIL: a tank % L short closed with no explanation', v_tol + 20;
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err NOT LIKE 'STOCK_VARIANCE_NEEDS_REASON%' THEN RAISE; END IF;
  END;
  RAISE NOTICE '  tank loss: refused without an explanation -- %', left(v_err, 90);

  -- 2. Inside tolerance needs no explanation.
  BEGIN
    PERFORM pg_temp.close_it(v_tol - 5, NULL);
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'rollback';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE '  tank loss: % L inside tolerance closes with no explanation', v_tol - 5;

  -- 3. With the explanation it closes; kept on the alert and the closing dip.
  PERFORM pg_temp.close_it(v_tol + 20, 'Leak at the fill point, reported');
  SELECT detail INTO v_flag FROM exception_flag WHERE shift_id = v_shf AND code = 'STOCK_VARIANCE' AND entity_id = v_tank::text;
  IF v_flag->>'reason' IS DISTINCT FROM 'Leak at the fill point, reported' THEN
    RAISE EXCEPTION 'FAIL: the alert does not carry the explanation: %', v_flag;
  END IF;
  IF (SELECT variance_reason FROM dip_reading WHERE shift_id = v_shf AND tank_id = v_tank AND context = 'SHIFT_CLOSE')
     IS DISTINCT FROM 'Leak at the fill point, reported' THEN
    RAISE EXCEPTION 'FAIL: the closing dip does not keep the explanation';
  END IF;
  RAISE NOTICE '  tank loss: closed; the alert and the closing dip keep the explanation (% L)', v_flag->>'variance_litres';

  -- 4. Charged to no one: the attendants owe exactly what they owed with exact dips.
  SELECT COALESCE(SUM(amount), 0) INTO v_owed FROM staff_shortage WHERE shift_id = v_shf;
  IF v_owed <> v_exact THEN RAISE EXCEPTION 'FAIL: the tank loss reached the attendants: % against %', v_owed, v_exact; END IF;
  SELECT COALESCE(SUM(l.amount), 0) INTO v_5100 FROM gl_line l JOIN gl_journal j ON j.id = l.journal_id JOIN gl_account a ON a.id = l.account_id
   WHERE j.source = 'shift' AND j.source_id = v_shf::text AND a.code = '5100' AND l.memo LIKE 'Stock loss%';
  IF v_5100 <= 0 THEN RAISE EXCEPTION 'FAIL: the loss is not in stock gains and losses (5100): %', v_5100; END IF;
  RAISE NOTICE '  tank loss: charged to no one (attendants still owe %); % in stock losses (5100)', v_owed, v_5100;
END $$;
ROLLBACK;
