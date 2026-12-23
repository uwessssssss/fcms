-- =============================================================================
-- 1280: a kerosene-style tank the depot owns and the station draws from.
-- One book stock for both; the station's close judges it (and needs its dip)
-- with no false alarm from the depot's own draws; the depot's close does not
-- judge it; the books move what the station sold from the depot's stock to
-- the station's at cost, through in transit (2200), which nets to nil.
-- Uses the depot's AGO tank and one of the station's AGO nozzles. Rolls back.
-- =============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
BEGIN;
SELECT set_config('app.tenant_id', '0a000000-0000-4000-8000-000000000001', true),
       set_config('app.staff_id', '10000000-0000-4000-8000-000000000003', true) \gset
CREATE TEMP TABLE ctx AS
SELECT (SELECT id FROM tank WHERE code = 'D2-AGO') AS dtank,
       (SELECT site_id FROM tank WHERE code = 'D2-AGO') AS depot,
       (SELECT id FROM site WHERE code = 'KIB01') AS stn,
       (SELECT id FROM shift WHERE state = 'OPEN' AND site_id = (SELECT id FROM site WHERE code = 'KIB01')) AS shf,
       NULL::uuid AS noz;
GRANT SELECT ON ctx TO fcms_app;
DO $$
DECLARE c record; v_pump uuid; v_noz uuid; v_a uuid;
BEGIN
  SELECT * INTO c FROM ctx;
  INSERT INTO pump (tenant_id, site_id, code, is_active) VALUES ('0a000000-0000-4000-8000-000000000001', c.stn, 'P-IK', TRUE)
  RETURNING id INTO v_pump;
  BEGIN
    INSERT INTO nozzle (tenant_id, site_id, pump_id, tank_id, code, integer_digits, decimal_digits, max_flow_lpm, is_active)
    VALUES ('0a000000-0000-4000-8000-000000000001', c.stn, v_pump, c.dtank, 'N-IK', 7, 2, 60, TRUE);
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'SHARED 1: a station nozzle went on the depot''s tank before it was shared';
  EXCEPTION WHEN check_violation THEN NULL; END;
  SET CONSTRAINTS ALL DEFERRED;
  BEGIN
    PERFORM fn_share_tank(c.dtank, c.stn, (SELECT id FROM staff WHERE employee_no = 'MGR01'));
    RAISE EXCEPTION 'SHARED 2: a station manager shared a tank';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM fn_share_tank(c.dtank, c.stn, '10000000-0000-4000-8000-0000000000a1');
  INSERT INTO nozzle (tenant_id, site_id, pump_id, tank_id, code, integer_digits, decimal_digits, max_flow_lpm, is_active)
  VALUES ('0a000000-0000-4000-8000-000000000001', c.stn, v_pump, c.dtank, 'N-IK', 7, 2, 60, TRUE) RETURNING id INTO v_noz;
  INSERT INTO nozzle_assignment (tenant_id, site_id, shift_id, nozzle_id, attendant_id, assigned_by, assigned_at)
  VALUES ('0a000000-0000-4000-8000-000000000001', c.stn, c.shf, v_noz, '10000000-0000-4000-8000-000000000010',
          '10000000-0000-4000-8000-000000000003', now() - interval '1 hour') RETURNING id INTO v_a;
  INSERT INTO meter_reading (tenant_id, site_id, nozzle_id, shift_id, assignment_id, is_opening, source,
                             volume_totalizer, electronic_totalizer, evidence, recorded_by, captured_at)
  VALUES ('0a000000-0000-4000-8000-000000000001', c.stn, v_noz, c.shf, v_a, TRUE, 'MANUAL', 1000, 1000, 'PENDING',
          '10000000-0000-4000-8000-000000000003', now() - interval '1 hour');
  RAISE NOTICE 'ok 1: head office shares the depot''s tank; then a station nozzle can draw from it';
END $$;
SET LOCAL ROLE fcms_app;
DO $$
DECLARE c record; v_d0 numeric; v_err text; r jsonb; v_flags int; v_xfer uuid;
        v_stn1200 numeric; v_dep1200 numeric; v_2200 numeric; v_draw int; v_shf_book numeric;
BEGIN
  SELECT * INTO c FROM ctx;
  -- The depot sends 500 L out of the shared tank while the station's shift runs.
  v_xfer := fn_transfer_stock('SH-1', c.dtank, (SELECT id FROM tank WHERE code = 'T2-AGO'), 500,
                              '10000000-0000-4000-8000-0000000000a1', 'UBA 9', now());
  -- The station closes: its nozzle on the shared tank sold 100 L. Every tank
  -- dips exactly to book, the shared one included.
  BEGIN
    r := fn_close_shift(c.shf, '10000000-0000-4000-8000-000000000003', 'SCHEDULED',
      (SELECT jsonb_agg(jsonb_build_object('assignment_id', na.id, 'is_rollover', false,
          'volume_totalizer', mo.volume_totalizer + 100, 'electronic_totalizer', mo.electronic_totalizer + 100))
         FROM nozzle_assignment na JOIN meter_reading mo ON mo.assignment_id = na.id AND mo.is_opening
        WHERE na.shift_id = c.shf AND na.state = 'ACTIVE'),
      (SELECT jsonb_agg(jsonb_build_object('tank_id', t.id, 'water_litres', 0,
                'product_litres', fn_book_stock(t.id) - 100 * (SELECT count(*) FROM nozzle n2 JOIN nozzle_assignment a2 ON a2.nozzle_id = n2.id
                                              WHERE a2.shift_id = c.shf AND a2.state = 'ACTIVE' AND n2.tank_id = t.id)))
         FROM tank t WHERE t.site_id = c.stn AND t.is_active),
      (SELECT jsonb_agg(jsonb_build_object('attendant_id', w.staff_id, 'cash', 0, 'tenders', '[]'::jsonb,
                                           'shortage_reason', 'test: handed in nothing'))
         FROM (SELECT DISTINCT attendant_id AS staff_id FROM nozzle_assignment WHERE shift_id = c.shf
               UNION SELECT attendant_id FROM cash_drop WHERE shift_id = c.shf AND voided_at IS NULL) w));
    RAISE EXCEPTION 'SHARED 3: the station closed with no dip of the shared tank';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err NOT LIKE 'MISSING_CLOSING_DIPS%D2-AGO%' THEN RAISE EXCEPTION 'SHARED 3: %', v_err; END IF;
  END;
  RAISE NOTICE 'ok 2: the station''s close needs a dip of the shared tank';

  r := fn_close_shift(c.shf, '10000000-0000-4000-8000-000000000003', 'SCHEDULED',
    (SELECT jsonb_agg(jsonb_build_object('assignment_id', na.id, 'is_rollover', false,
        'volume_totalizer', mo.volume_totalizer + 100, 'electronic_totalizer', mo.electronic_totalizer + 100))
       FROM nozzle_assignment na JOIN meter_reading mo ON mo.assignment_id = na.id AND mo.is_opening
      WHERE na.shift_id = c.shf AND na.state = 'ACTIVE'),
    (SELECT jsonb_agg(jsonb_build_object('tank_id', t.id, 'water_litres', 0,
              'product_litres', fn_book_stock(t.id) - 100 * (SELECT count(*) FROM nozzle n2 JOIN nozzle_assignment a2 ON a2.nozzle_id = n2.id
                                            WHERE a2.shift_id = c.shf AND a2.state = 'ACTIVE' AND n2.tank_id = t.id)))
       FROM tank t WHERE (t.site_id = c.stn OR t.shared_site_id = c.stn) AND t.is_active),
    (SELECT jsonb_agg(jsonb_build_object('attendant_id', w.staff_id, 'cash', 0, 'tenders', '[]'::jsonb,
                                         'shortage_reason', 'test: handed in nothing'))
       FROM (SELECT DISTINCT attendant_id AS staff_id FROM nozzle_assignment WHERE shift_id = c.shf
             UNION SELECT attendant_id FROM cash_drop WHERE shift_id = c.shf AND voided_at IS NULL) w));
  SELECT count(*) INTO v_flags FROM exception_flag WHERE shift_id = c.shf AND code = 'STOCK_VARIANCE' AND entity_id = c.dtank::text;
  IF v_flags > 0 THEN RAISE EXCEPTION 'SHARED 4: a false stock alarm on the shared tank'; END IF;
  RAISE NOTICE 'ok 3: the depot sent 500 L out mid-shift and the station sold 100 L from it: dipped to book, no alarm';

  SELECT COALESCE(SUM(l.amount), 0) INTO v_stn1200 FROM gl_line l JOIN gl_account a ON a.id = l.account_id JOIN gl_journal j ON j.id = l.journal_id
   WHERE a.code = '1200' AND l.tank_id = c.dtank AND l.site_id = c.stn
     AND ((j.source = 'shift' AND j.source_id = c.shf::text) OR (j.source = 'shared_tank_draw' AND j.source_id LIKE c.shf::text || ':%'));
  SELECT COALESCE(SUM(l.amount), 0), count(DISTINCT j.id) INTO v_dep1200, v_draw FROM gl_line l JOIN gl_account a ON a.id = l.account_id JOIN gl_journal j ON j.id = l.journal_id
   WHERE a.code = '1200' AND l.tank_id = c.dtank AND l.site_id = c.depot AND j.source = 'shared_tank_draw' AND j.source_id LIKE c.shf::text || ':%';
  SELECT COALESCE(SUM(l.amount), 0) INTO v_2200 FROM gl_line l JOIN gl_account a ON a.id = l.account_id JOIN gl_journal j ON j.id = l.journal_id
   WHERE a.code = '2200' AND j.source = 'shared_tank_draw' AND j.source_id LIKE c.shf::text || ':%';
  IF v_draw <> 1 OR v_stn1200 <> 0 OR v_dep1200 >= 0 OR v_2200 <> 0 THEN
    RAISE EXCEPTION 'SHARED 5: station stock % (want 0), depot stock % (want below 0), in transit % (want 0), journals %', v_stn1200, v_dep1200, v_2200, v_draw;
  END IF;
  RAISE NOTICE 'ok 4: the books move the 100 L (% at cost) off the depot''s stock; the station''s stock is untouched; in transit nets to nil', -v_dep1200;
END $$;
-- The owner's close records the dip and judges nothing.
RESET ROLE;
DO $$
DECLARE c record; v_ds uuid;
BEGIN
  SELECT * INTO c FROM ctx;
  PERFORM set_config('app.staff_id', '10000000-0000-4000-8000-0000000000d2', true);
  INSERT INTO shift (tenant_id, site_id, business_date, label, state, opened_by, opened_at)
  VALUES ('0a000000-0000-4000-8000-000000000001', c.depot, current_date, 'DAY', 'OPEN', '10000000-0000-4000-8000-0000000000d2', now())
  RETURNING id INTO v_ds;
  IF fn_close_variance(c.dtank, fn_book_stock(c.dtank) - 1000, now(), v_ds) <> 0 THEN
    RAISE EXCEPTION 'SHARED 6: the depot''s close judged the shared tank';
  END IF;
  IF fn_close_variance((SELECT id FROM tank WHERE code = 'D1-PMS'), fn_book_stock((SELECT id FROM tank WHERE code = 'D1-PMS')) - 1000, now(), v_ds) = 0 THEN
    RAISE EXCEPTION 'SHARED 7: the depot''s own tanks stopped being judged';
  END IF;
  RAISE NOTICE 'ok 5: the depot''s close does not judge the shared tank (the station''s open sales are not in yet); its own tanks still are';
END $$;
ROLLBACK;
