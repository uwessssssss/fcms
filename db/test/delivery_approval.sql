-- =============================================================================
-- FCMS -- test/delivery_approval.sql   (1160; audit of 16 Dec 2026, item 7)
--
-- A received truck waits for a manager's approval, and the gains and losses
-- report carries trucks beside the dips:
--   1  the person who received a truck cannot approve it
--   2  a truck beyond the transit tolerance needs a written note
--   3  with a note, another manager approves it; the truck statement names them
--   4  a truck is approved once
--   5  a truck not yet received cannot be approved
--   6  the day's line carries the truck's loss, and the running total adds up
-- Run AFTER the seeds (one_station). Rolls back.
-- =============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
BEGIN;
SELECT set_config('app.tenant_id', '0a000000-0000-4000-8000-000000000001', true) \gset

DO $$
DECLARE
  c_site uuid := '0b000000-0000-4000-8000-000000000001';
  c_sup  uuid := '10000000-0000-4000-8000-000000000002';   -- SUP01 receives
  c_mgr  uuid := '10000000-0000-4000-8000-0000000000a1';   -- (1230) HO01 approves: head office
  c_stn  uuid := '10000000-0000-4000-8000-000000000001';   -- MGR01, the station's manager
  v_tank uuid; v_prod uuid; v_shift uuid; v_del uuid; v_new uuid; v_day date;
  v_who text; v_loss numeric; v_cum numeric; v_sum numeric;
BEGIN
  PERFORM set_config('app.staff_id', c_sup::text, true);
  SELECT id, product_id INTO v_tank, v_prod FROM tank WHERE site_id = c_site ORDER BY code LIMIT 1;
  SELECT id INTO v_shift FROM shift WHERE site_id = c_site ORDER BY opened_at DESC LIMIT 1;
  IF v_shift IS NULL THEN RAISE EXCEPTION 'APPROVAL: the seeds have no shift at the station'; END IF;

  -- A truck billed 6,720 L at 20 C that put 6,600 L in the tank: 1.79 % short.
  INSERT INTO delivery (tenant_id, site_id, delivery_note_no, truck_reg, transporter, status,
                        seals_intact, arrived_at, decant_ended_at, decant_shift_id, received_by)
  VALUES ('0a000000-0000-4000-8000-000000000001', c_site, 'DN-APPROVAL-1', 'UBK 001A', 'Test Haulage',
          'RECEIVED', true, now(), now(), v_shift, c_sup)
  RETURNING id INTO v_del;
  INSERT INTO delivery_line (tenant_id, delivery_id, tank_id, product_id, loaded_litres, received_litres, unit_cost)
  VALUES ('0a000000-0000-4000-8000-000000000001', v_del, v_tank, v_prod, 6720, 6600, 4200);

  BEGIN
    PERFORM fn_approve_delivery(v_del, c_sup, 'I received it myself');
    RAISE EXCEPTION 'APPROVAL 1: the receiver approved their own truck';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'APPROVE_OWN_RECEIPT%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'ok  1: the person who received a truck cannot approve it';

  -- (1230) Head office approves, whatever the size: the station's manager cannot.
  PERFORM set_config('app.staff_id', c_stn::text, true);
  BEGIN
    PERFORM fn_approve_delivery(v_del, c_stn, 'Short 120 L, claim raised with Test Haulage');
    RAISE EXCEPTION 'APPROVAL 1b: the station manager approved a truck';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM NOT LIKE 'HEAD_OFFICE_APPROVES%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'ok 1b: a station manager cannot approve a truck: head office does';

  PERFORM set_config('app.staff_id', c_mgr::text, true);
  BEGIN
    PERFORM fn_approve_delivery(v_del, c_mgr, 'ok');
    RAISE EXCEPTION 'APPROVAL 2: a truck 1.79%% short was approved with no real note';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'APPROVAL_NOTE_REQUIRED%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'ok  2: a truck beyond the transit tolerance needs a written note';

  PERFORM fn_approve_delivery(v_del, c_mgr, 'Short 120 L, claim raised with Test Haulage');
  SELECT approved_by_name INTO v_who FROM v_truck_statement WHERE delivery_id = v_del;
  IF v_who IS DISTINCT FROM (SELECT full_name FROM staff WHERE id = c_mgr) THEN
    RAISE EXCEPTION 'APPROVAL 3: the truck statement names % as the approver', v_who;
  END IF;
  RAISE NOTICE 'ok  3: another manager approves it with a note; the truck statement names them';

  BEGIN
    PERFORM fn_approve_delivery(v_del, c_mgr, 'Again, same truck');
    RAISE EXCEPTION 'APPROVAL 4: a truck was approved twice';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'ALREADY_APPROVED%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'ok  4: a truck is approved once';

  INSERT INTO delivery (tenant_id, site_id, delivery_note_no, status, arrived_at)
  VALUES ('0a000000-0000-4000-8000-000000000001', c_site, 'DN-APPROVAL-2', 'ARRIVED', now())
  RETURNING id INTO v_new;
  BEGIN
    PERFORM fn_approve_delivery(v_new, c_mgr, 'Not dipped yet but approve');
    RAISE EXCEPTION 'APPROVAL 5: a truck not yet received was approved';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'DELIVERY_NOT_RECEIVED%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'ok  5: a truck not yet received cannot be approved';

  v_day := fn_business_date(c_site, now());
  SELECT truck_loss_litres INTO v_loss FROM fn_stock_gain_loss_by_day(v_day - 30, v_day)
   WHERE tank_id = v_tank AND business_date = v_day;
  IF v_loss IS DISTINCT FROM 120.000 THEN
    RAISE EXCEPTION 'APPROVAL 6: the day''s line shows % L of truck loss, not 120', v_loss;
  END IF;
  SELECT cumulative_litres INTO v_cum FROM fn_stock_gain_loss_by_day(v_day - 30, v_day)
   WHERE tank_id = v_tank ORDER BY business_date DESC LIMIT 1;
  SELECT sum(day_litres) INTO v_sum FROM fn_stock_gain_loss_by_day(v_day - 30, v_day) WHERE tank_id = v_tank;
  IF v_cum IS DISTINCT FROM v_sum THEN
    RAISE EXCEPTION 'APPROVAL 6: the running total % is not the sum of the days %', v_cum, v_sum;
  END IF;
  IF (SELECT sum(month_litres) FROM fn_stock_gain_loss_by_month(v_day - 30, v_day) m
        JOIN tank t ON t.id = v_tank JOIN product p ON p.id = t.product_id
       WHERE m.product_code = p.code AND m.site_id = c_site)
     IS DISTINCT FROM (SELECT sum(day_litres) FROM fn_stock_gain_loss_by_day(v_day - 30, v_day) d
                         JOIN tank t ON t.id = d.tank_id WHERE t.product_id = v_prod AND d.site_id = c_site) THEN
    RAISE EXCEPTION 'APPROVAL 6: the months do not add up to the days';
  END IF;
  RAISE NOTICE 'ok  6: the day carries the truck''s 120 L loss; the running total and the months add up';
END $$;

ROLLBACK;
