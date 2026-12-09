-- =============================================================================
-- FCMS -- each tank's reorder level, and how a tank stands (migration 1050).
--   psql -d fcms -f db/test/tank_reorder.sql
--
-- Run after the seeds. Everything is rolled back.
--
--   1  a tank added without a level starts at 3,000 L; a negative level is refused
--   2  at or below its own level a tank is critical, whatever its percentage;
--      a litre above, it is not
--   3  a tank that took a delivery today is replenishing, not critical
--   4  the draw counts what leaves a depot tank: truck loads and transfers out,
--      over the days the depot traded (it counted nozzle sales only, so a depot
--      tank had no draw and no time to empty)
-- =============================================================================
\set ON_ERROR_STOP 1
BEGIN;
SELECT set_config('app.tenant_id', (SELECT tenant_id::text FROM site WHERE kind = 'DEPOT' ORDER BY created_at LIMIT 1), true);

DO $$
DECLARE
  tn uuid; depot uuid; sup uuid; d2 uuid; t2 uuid; prod uuid; cust uuid; tk uuid; shift uuid;
  on_hand numeric; draw numeric; before numeric; del uuid;
BEGIN
  SELECT id, tenant_id INTO depot, tn FROM site WHERE kind = 'DEPOT' ORDER BY created_at LIMIT 1;
  SELECT t.id, t.product_id INTO d2, prod FROM tank t JOIN product p ON p.id = t.product_id
   WHERE t.site_id = depot AND p.code = 'AGO';
  SELECT t.id INTO t2 FROM tank t JOIN site s ON s.id = t.site_id
   WHERE s.kind = 'STATION' AND t.product_id = prod ORDER BY s.created_at LIMIT 1;

  -- 1
  INSERT INTO tank (tenant_id, site_id, product_id, code, nominal_litres, safe_fill, dead_stock, max_dip_mm)
  VALUES (tn, depot, prod, 'TEST-RO', 40000, 38000, 0, 3000) RETURNING id INTO tk;
  IF (SELECT reorder_litres FROM tank WHERE id = tk) <> 3000 THEN
    RAISE EXCEPTION 'FAIL 1: a new tank starts at %, not 3,000 L', (SELECT reorder_litres FROM tank WHERE id = tk);
  END IF;
  BEGIN
    UPDATE tank SET reorder_litres = -1 WHERE id = tk;
    RAISE EXCEPTION 'FAIL 1: a negative reorder level was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1  a new tank starts at 3,000 L; a negative level is refused';

  -- 2  D2-AGO holds tens of thousands of litres: critical only by its own level.
  on_hand := fn_tank_on_hand(d2);
  UPDATE tank SET reorder_litres = on_hand WHERE id = d2;
  IF fn_tank_status(d2) <> 'critical' THEN
    RAISE EXCEPTION 'FAIL 2: % L at a level of % L is %, not critical', on_hand, on_hand, fn_tank_status(d2);
  END IF;
  UPDATE tank SET reorder_litres = on_hand - 1 WHERE id = d2;
  IF fn_tank_status(d2) = 'critical' THEN
    RAISE EXCEPTION 'FAIL 2: % L above a level of % L is still critical', on_hand, on_hand - 1;
  END IF;
  RAISE NOTICE 'ok 2  % L is critical at a level of % L, and not at % L', round(on_hand), round(on_hand), round(on_hand - 1);

  -- 3
  UPDATE tank SET reorder_litres = on_hand WHERE id = d2;
  INSERT INTO delivery (tenant_id, site_id, delivery_note_no, status, arrived_at, decant_ended_at)
  VALUES (tn, depot, 'TEST-RO-1', 'ARRIVED', now(), now()) RETURNING id INTO del;
  INSERT INTO delivery_line (tenant_id, delivery_id, tank_id, product_id, loaded_litres)
  VALUES (tn, del, d2, prod, 1000);
  IF fn_tank_status(d2) <> 'replenishing' THEN
    RAISE EXCEPTION 'FAIL 3: a tank decanted into today is %, not replenishing', fn_tank_status(d2);
  END IF;
  DELETE FROM delivery_line WHERE delivery_id = del; DELETE FROM delivery WHERE id = del;
  RAISE NOTICE 'ok 3  a tank that took a delivery today is replenishing, not critical';

  -- 4  On a depot's one trading day, a 6,000 L load and a 2,000 L transfer out add
  --    8,000 L to its day's draw (the seed's own loads are already counted).
  SELECT id INTO sup FROM staff WHERE site_id = depot AND role = 'SUPERVISOR' AND is_active LIMIT 1;
  PERFORM set_config('app.staff_id', sup::text, true);
  IF fn_tank_draw_per_day(d2) IS NOT NULL THEN
    RAISE EXCEPTION 'FAIL 4: a depot with no shifts has a draw of %', fn_tank_draw_per_day(d2);
  END IF;
  shift := (fn_open_depot_day(depot, sup,
            (SELECT jsonb_agg(jsonb_build_object('tank_id', t.id, 'product_litres', round(fn_book_stock(t.id), 2)))
               FROM tank t WHERE t.site_id = depot AND t.is_active AND t.code <> 'TEST-RO'), NULL, 'DAY'));
  before := COALESCE(fn_tank_draw_per_day(d2), 0);
  SELECT id INTO cust FROM credit_customer WHERE is_active ORDER BY code LIMIT 1;
  INSERT INTO bulk_sale (tenant_id, site_id, tank_id, product_id, customer_id, invoice_no, truck_reg,
                         metered_litres, litres, basis, unit_price, amount, unit_cost, payment_terms, recorded_by)
  VALUES (tn, depot, d2, prod, cust, 'TEST-RO-INV', 'UAA 001A', 6000, 6000, 'METER', 6500, 39000000,
          fn_weighted_avg_cost(d2), 'CASH', sup);
  PERFORM fn_transfer_stock('TEST-RO-TRF', d2, t2, 2000, sup, 'UAA 002A', now());
  draw := fn_tank_draw_per_day(d2);
  IF draw - before IS DISTINCT FROM 8000.0 THEN
    RAISE EXCEPTION 'FAIL 4: a 6,000 L load and a 2,000 L transfer added % L to the day''s draw, not 8,000', draw - before;
  END IF;
  RAISE NOTICE 'ok 4  a load and a transfer out add 8,000 L to the depot tank''s day: % -> % L', before, draw;
END $$;

ROLLBACK;
