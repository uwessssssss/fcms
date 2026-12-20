-- =============================================================================
-- FCMS -- test/alerts_that_matter.sql   (1180; status review of 19 Dec 2026)
--
--   1  an attendant over the carry limit has one open alert, CRITICAL,
--      however many times it is raised; it counts the raises
--   2  once a manager clears it, the next raise opens a new one
--   3  a customer over the limit has one open alert; another customer has theirs
--   4  a cash shortage is a WARN (it is charged to the attendant)
--   5  a stock variance is not merged: each one is its own CRITICAL alert
-- Run AFTER the seeds (one_station). Rolls back.
-- =============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
BEGIN;
SELECT set_config('app.tenant_id', '0a000000-0000-4000-8000-000000000001', true) \gset

DO $$
DECLARE
  c_t    uuid := '0a000000-0000-4000-8000-000000000001';
  c_site uuid := '0b000000-0000-4000-8000-000000000001';
  v_mgr  uuid; v_att uuid; a1 bigint; a2 bigint; a3 bigint; c1 bigint; c2 bigint; c3 bigint;
  v_n int; v_lvl text;
BEGIN
  SELECT id INTO v_mgr FROM staff WHERE site_id = c_site AND role = 'MANAGER' ORDER BY employee_no LIMIT 1;
  SELECT id INTO v_att FROM staff WHERE site_id = c_site AND role = 'ATTENDANT' ORDER BY employee_no LIMIT 1;
  PERFORM set_config('app.staff_id', v_mgr::text, true);

  -- 1
  a1 := fn_raise_flag(c_t, c_site, NULL, 'nozzle_assignment', 'a', 'SHORTAGE_CARRY_EXCEEDED', 'WARN',
                      jsonb_build_object('attendant_id', v_att, 'owes', 250000));
  a2 := fn_raise_flag(c_t, c_site, NULL, 'nozzle_assignment', 'b', 'SHORTAGE_CARRY_EXCEEDED', 'WARN',
                      jsonb_build_object('attendant_id', v_att, 'owes', 270000));
  SELECT count(*) INTO v_n FROM exception_flag
   WHERE code = 'SHORTAGE_CARRY_EXCEEDED' AND resolved_at IS NULL AND detail->>'subject' = v_att::text;
  SELECT level::text INTO v_lvl FROM exception_flag WHERE id = a1;
  IF a1 <> a2 OR v_n <> 1 OR v_lvl <> 'CRITICAL'
     OR (SELECT (detail->>'times')::int FROM exception_flag WHERE id = a1) <> 2
     OR (SELECT (detail->>'owes')::numeric FROM exception_flag WHERE id = a1) <> 270000 THEN
    RAISE EXCEPTION 'ALERTS 1: % open, level %, ids % and %', v_n, v_lvl, a1, a2;
  END IF;
  RAISE NOTICE 'ok  1: one open CRITICAL alert per owing attendant, counting its raises';

  -- 2
  UPDATE exception_flag SET resolved_at = now(), resolved_by = v_mgr,
         resolution = 'Spoke to the attendant; repayment plan agreed'
   WHERE id = a1;
  a3 := fn_raise_flag(c_t, c_site, NULL, 'nozzle_assignment', 'c', 'SHORTAGE_CARRY_EXCEEDED', 'WARN',
                      jsonb_build_object('attendant_id', v_att, 'owes', 280000));
  IF a3 = a1 OR (SELECT resolved_at FROM exception_flag WHERE id = a3) IS NOT NULL THEN
    RAISE EXCEPTION 'ALERTS 2: after the clear the raise went into the cleared alert';
  END IF;
  RAISE NOTICE 'ok  2: after a manager clears it, the next raise opens a new alert';

  -- 3
  c1 := fn_raise_flag(c_t, c_site, NULL, 'credit_sale', 'x', 'CREDIT_LIMIT_EXCEEDED', 'WARN',
                      jsonb_build_object('customer', 'Alerts Test Haulier', 'this_sale', 100));
  c2 := fn_raise_flag(c_t, c_site, NULL, 'credit_sale', 'y', 'CREDIT_LIMIT_EXCEEDED', 'WARN',
                      jsonb_build_object('customer', 'Alerts Test Haulier', 'this_sale', 200));
  c3 := fn_raise_flag(c_t, c_site, NULL, 'credit_sale', 'z', 'CREDIT_LIMIT_EXCEEDED', 'WARN',
                      jsonb_build_object('customer', 'Another Test Haulier', 'this_sale', 300));
  IF c1 <> c2 OR c3 = c1 THEN
    RAISE EXCEPTION 'ALERTS 3: ids % % %', c1, c2, c3;
  END IF;
  RAISE NOTICE 'ok  3: one open alert per customer over the limit';

  -- 4
  a1 := fn_raise_flag(c_t, c_site, NULL, 'cash_up', 'q', 'CASH_SHORT', 'CRITICAL',
                      jsonb_build_object('attendant_id', v_att, 'amount', 35000));
  IF (SELECT level::text FROM exception_flag WHERE id = a1) <> 'WARN' THEN
    RAISE EXCEPTION 'ALERTS 4: a cash shortage was raised CRITICAL';
  END IF;
  RAISE NOTICE 'ok  4: a cash shortage is a WARN';

  -- 5
  a1 := fn_raise_flag(c_t, c_site, NULL, 'tank', 't1', 'STOCK_VARIANCE', 'CRITICAL', '{"litres": -40}');
  a2 := fn_raise_flag(c_t, c_site, NULL, 'tank', 't1', 'STOCK_VARIANCE', 'CRITICAL', '{"litres": -55}');
  IF a1 = a2 OR (SELECT count(*) FROM exception_flag WHERE id IN (a1, a2) AND level = 'CRITICAL') <> 2 THEN
    RAISE EXCEPTION 'ALERTS 5: stock variances were merged or downgraded';
  END IF;
  RAISE NOTICE 'ok  5: each stock variance is its own CRITICAL alert';
END $$;

ROLLBACK;
