-- =============================================================================
-- FCMS v2 -- test/running_stock.sql
--
-- The running stock and cost (990) give the answers the full-history
-- arithmetic gave: at every movement of every tank, and after a movement is
-- recorded with an earlier time than ones already there. The reference below
-- is the old fn_book_stock and fn_weighted_avg_cost, kept verbatim.
-- Run after the seeds and scenarios. Rolls back.
-- =============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
BEGIN;
CREATE FUNCTION pg_temp.ref_stock(p_tank uuid, p_at timestamptz) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT COALESCE(SUM(signed_litres), 0)::numeric(12,3) FROM fuel_movement WHERE tank_id = p_tank AND occurred_at <= p_at;
$$;
CREATE FUNCTION pg_temp.ref_avg(p_tank uuid, p_at timestamptz) RETURNS numeric LANGUAGE plpgsql STABLE AS $$
DECLARE v_stock numeric := 0; v_avg numeric := NULL; r record;
BEGIN
  FOR r IN SELECT kind, signed_litres, unit_cost FROM fuel_movement
            WHERE tank_id = p_tank AND occurred_at <= p_at ORDER BY occurred_at, id LOOP
    IF r.kind IN ('OPENING_BALANCE', 'DELIVERY_IN', 'BULK_IN') AND r.unit_cost > 0 AND r.signed_litres > 0 THEN
      IF v_avg IS NULL OR v_stock <= 0 THEN v_avg := r.unit_cost;
      ELSE v_avg := (v_stock * v_avg + r.signed_litres * r.unit_cost) / (v_stock + r.signed_litres); END IF;
    END IF;
    v_stock := v_stock + r.signed_litres;
  END LOOP;
  RETURN round(v_avg, 4);
END $$;

DO $$
DECLARE v_bad int; v_n int; v_tank uuid := '0d000000-0000-4000-8000-00000000d002'; v_first timestamptz;
BEGIN
  PERFORM set_config('app.tenant_id', '0a000000-0000-4000-8000-000000000001', true);
  SELECT count(*), count(*) FILTER (WHERE fn_book_stock(tank_id, occurred_at) IS DISTINCT FROM pg_temp.ref_stock(tank_id, occurred_at)
                                       OR fn_weighted_avg_cost(tank_id, occurred_at) IS DISTINCT FROM pg_temp.ref_avg(tank_id, occurred_at))
    INTO v_n, v_bad FROM fuel_movement;
  IF v_bad > 0 THEN RAISE EXCEPTION 'FAIL: % of % movements give a different stock or cost from the full history', v_bad, v_n; END IF;

  -- Fuel with a cost recorded now but dated before everything else in the
  -- tank: every later figure, stock and average cost, must move with it.
  SELECT min(occurred_at) - interval '1 hour' INTO v_first FROM fuel_movement WHERE tank_id = v_tank;
  INSERT INTO fuel_movement (tenant_id, site_id, tank_id, product_id, kind, litres, signed_litres, unit_cost, occurred_at, recorded_by)
  SELECT t.tenant_id, t.site_id, v_tank, t.product_id, 'OPENING_BALANCE', 1000, 1000, 9999, v_first, '10000000-0000-4000-8000-000000000001'
    FROM tank t WHERE t.id = v_tank;
  SELECT count(*) FILTER (WHERE fn_book_stock(tank_id, occurred_at) IS DISTINCT FROM pg_temp.ref_stock(tank_id, occurred_at)
                             OR fn_weighted_avg_cost(tank_id, occurred_at) IS DISTINCT FROM pg_temp.ref_avg(tank_id, occurred_at))
    INTO v_bad FROM fuel_movement WHERE tank_id = v_tank;
  IF v_bad > 0 THEN RAISE EXCEPTION 'FAIL: after back-dated fuel % movements disagree with the full history', v_bad; END IF;
  RAISE NOTICE 'ok  running stock and cost = the full history at all % movements, and after back-dated fuel', v_n;
END $$;
ROLLBACK;
