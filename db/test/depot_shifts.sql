-- =============================================================================
-- FCMS v2 -- test/depot_shifts.sql
--
-- A depot runs a day shift and a night shift on the same date (820). Each
-- answers for its own loads: the night close does not count the day's again.
-- Run after the seeds. Rolls back.
-- =============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
BEGIN;
DO $$
DECLARE
  c_site uuid := '0b000000-0000-4000-8000-000000000002';
  c_tank uuid := '0d000000-0000-4000-8000-00000000d001';
  c_tank2 uuid := '0d000000-0000-4000-8000-00000000d002';
  c_mgr  uuid := '10000000-0000-4000-8000-0000000000d1';   -- (1150) the depot's own manager
  v_day uuid; v_night uuid; v_r jsonb; v_out numeric; v_cust uuid; v_prod uuid;
  v_seg int; v_lbl text; v_date date; v_view_day numeric; v_view_night numeric;
BEGIN
  PERFORM set_config('app.tenant_id', '0a000000-0000-4000-8000-000000000001', true);
  PERFORM set_config('app.staff_id', c_mgr::text, true);
  SELECT customer_id INTO v_cust FROM bulk_sale WHERE site_id = c_site AND customer_id IS NOT NULL LIMIT 1;
  SELECT product_id INTO v_prod FROM tank WHERE id = c_tank;

  -- The day shift: opened ten hours ago, one load of 3,000 L five hours ago.
  v_day := fn_open_depot_day(c_site, c_mgr, jsonb_build_array(
             jsonb_build_object('tank_id', c_tank, 'product_litres', fn_book_stock(c_tank)),
             jsonb_build_object('tank_id', c_tank2, 'product_litres', fn_book_stock(c_tank2))), NULL, 'DAY');
  UPDATE shift SET opened_at = now() - interval '10 hours' WHERE id = v_day;
  INSERT INTO bulk_sale (tenant_id, site_id, tank_id, product_id, customer_id, invoice_no, truck_reg,
                         litres, metered_litres, basis, unit_price, amount, unit_cost, payment_terms, loaded_at, recorded_by)
  VALUES ('0a000000-0000-4000-8000-000000000001', c_site, c_tank, v_prod, v_cust, 'DS-DAY-1', 'UBA 001A',
          3000, 3000, 'METER', 5000, 15000000, 4500, 'CREDIT', now() - interval '5 hours', c_mgr);
  PERFORM fn_close_depot_day(v_day, c_mgr, jsonb_build_array(
             jsonb_build_object('tank_id', c_tank, 'product_litres', fn_book_stock(c_tank)),
             jsonb_build_object('tank_id', c_tank2, 'product_litres', fn_book_stock(c_tank2))));
  UPDATE shift SET closed_at = now() - interval '4 hours' WHERE id = v_day;

  -- The night shift, same business date: opened three hours ago, one load of 1,000 L.
  SELECT business_date INTO v_date FROM shift WHERE id = v_day;
  v_night := fn_open_depot_day(c_site, c_mgr, jsonb_build_array(
             jsonb_build_object('tank_id', c_tank, 'product_litres', fn_book_stock(c_tank)),
             jsonb_build_object('tank_id', c_tank2, 'product_litres', fn_book_stock(c_tank2))), v_date, 'NIGHT');
  UPDATE shift SET opened_at = now() - interval '3 hours' WHERE id = v_night;
  INSERT INTO bulk_sale (tenant_id, site_id, tank_id, product_id, customer_id, invoice_no, truck_reg,
                         litres, metered_litres, basis, unit_price, amount, unit_cost, payment_terms, loaded_at, recorded_by)
  VALUES ('0a000000-0000-4000-8000-000000000001', c_site, c_tank, v_prod, v_cust, 'DS-NIGHT-1', 'UBA 002A',
          1000, 1000, 'METER', 5000, 5000000, 4500, 'CREDIT', now() - interval '1 hour', c_mgr);
  v_r := fn_close_depot_day(v_night, c_mgr, jsonb_build_array(
             jsonb_build_object('tank_id', c_tank, 'product_litres', fn_book_stock(c_tank)),
             jsonb_build_object('tank_id', c_tank2, 'product_litres', fn_book_stock(c_tank2))));

  SELECT (t->>'loaded_out')::numeric INTO v_out FROM jsonb_array_elements(v_r->'tanks') t WHERE t->>'tank' =
         (SELECT code FROM tank WHERE id = c_tank);
  IF v_out <> 1000 THEN
    RAISE EXCEPTION 'FAIL depot shifts: the night close counted % L loaded, not its own 1,000', v_out;
  END IF;
  SELECT label, segment INTO v_lbl, v_seg FROM shift WHERE id = v_night;
  IF v_lbl <> 'NIGHT' OR v_seg <> 1 THEN
    RAISE EXCEPTION 'FAIL depot shifts: the night shift is % part %', v_lbl, v_seg;
  END IF;
  SELECT litres_out INTO v_view_day FROM v_depot_day_activity WHERE shift_id = v_day;
  SELECT litres_out INTO v_view_night FROM v_depot_day_activity WHERE shift_id = v_night;
  IF v_view_day <> 3000 OR v_view_night <> 1000 THEN
    RAISE EXCEPTION 'FAIL depot shifts: the screen shows % L for the day and % for the night; expected 3,000 and 1,000', v_view_day, v_view_night;
  END IF;
  -- A second day shift on that date is refused in words, not by the unique key.
  BEGIN
    PERFORM fn_open_depot_day(c_site, c_mgr, jsonb_build_array(
             jsonb_build_object('tank_id', c_tank, 'product_litres', fn_book_stock(c_tank)),
             jsonb_build_object('tank_id', c_tank2, 'product_litres', fn_book_stock(c_tank2))), v_date, 'DAY');
    RAISE EXCEPTION 'FAIL depot shifts: a second day shift opened on %', v_date;
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'SHIFT_ALREADY_RAN:%' THEN RAISE EXCEPTION 'FAIL depot shifts: refused as %, not in words', SQLERRM; END IF;
  END;
  BEGIN
    PERFORM fn_open_depot_day(c_site, c_mgr, '[{"tank_id":"0d000000-0000-4000-8000-00000000d001","product_litres":1}]'::jsonb, NULL, 'EVENING');
    RAISE EXCEPTION 'FAIL depot shifts: an EVENING shift was opened';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'PASS  depot shifts: a day and a night on one date, each closing on its own loads';
END $$;
ROLLBACK;
