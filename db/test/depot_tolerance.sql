-- =============================================================================
-- FCMS v2 -- test/depot_tolerance.sql
--
-- A depot shift is held to the depot's own limits when head office has set
-- them, and to the station's when it has not (940). The same shift -- 120 L
-- off its book on a 20,000 L day, 0.6% -- is a critical stock alarm under the
-- station's 50 L / 0.5%, and within a depot limit of 200 L / 0.8%.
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
  v_cust uuid; v_prod uuid; v_shift uuid; v_date date; v_flags int; lbl text;
BEGIN
  PERFORM set_config('app.tenant_id', '0a000000-0000-4000-8000-000000000001', true);
  PERFORM set_config('app.staff_id', c_mgr::text, true);
  SELECT id INTO v_cust FROM credit_customer WHERE code = 'WHL-01';
  SELECT product_id INTO v_prod FROM tank WHERE id = c_tank;
  UPDATE tenant_policy SET depot_variance_litres = NULL, depot_variance_pct = NULL;

  FOREACH lbl IN ARRAY ARRAY['DAY', 'NIGHT'] LOOP
    IF lbl = 'NIGHT' THEN
      -- Head office sets the depot's own limits.
      UPDATE tenant_policy SET depot_variance_litres = 200, depot_variance_pct = 0.8;
    END IF;
    v_shift := fn_open_depot_day(c_site, c_mgr, jsonb_build_array(
                 jsonb_build_object('tank_id', c_tank, 'product_litres', fn_book_stock(c_tank)),
                 jsonb_build_object('tank_id', c_tank2, 'product_litres', fn_book_stock(c_tank2))), v_date, lbl);
    SELECT business_date INTO v_date FROM shift WHERE id = v_shift;
    UPDATE shift SET opened_at = now() - interval '6 hours' WHERE id = v_shift;
    INSERT INTO bulk_sale (tenant_id, site_id, tank_id, product_id, customer_id, invoice_no, truck_reg,
                           litres, metered_litres, basis, unit_price, amount, unit_cost, payment_terms, loaded_at, recorded_by)
    VALUES ('0a000000-0000-4000-8000-000000000001', c_site, c_tank, v_prod, v_cust, 'TOL-' || lbl, 'UBA 009A',
            20000, 20000, 'METER', 5000, 100000000, 4500, 'CASH', now() - interval '3 hours', c_mgr);
    PERFORM fn_close_depot_day(v_shift, c_mgr, jsonb_build_array(
               jsonb_build_object('tank_id', c_tank, 'product_litres', fn_book_stock(c_tank) - 120,
                                  'variance_reason', 'Test: meter against dip'),
               jsonb_build_object('tank_id', c_tank2, 'product_litres', fn_book_stock(c_tank2))));
    SELECT count(*) INTO v_flags FROM exception_flag
     WHERE shift_id = v_shift AND code = 'STOCK_VARIANCE' AND entity_id = c_tank::text;
    IF lbl = 'DAY' AND v_flags <> 1 THEN
      RAISE EXCEPTION 'FAIL: under the station''s limits 120 L off on 20,000 L raised % alarm(s), not 1', v_flags;
    END IF;
    IF lbl = 'NIGHT' AND v_flags <> 0 THEN
      RAISE EXCEPTION 'FAIL: under the depot''s 200 L / 0.8%% the same shift raised % alarm(s)', v_flags;
    END IF;
  END LOOP;
  RAISE NOTICE 'ok  a depot shift is held to the depot''s own limits when set, the station''s when not';
END $$;
ROLLBACK;
