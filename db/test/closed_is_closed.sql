-- =============================================================================
-- FCMS -- test/closed_is_closed.sql   (1170; full system test of 18 Dec 2026)
--
--   1  a received truck cannot be received again: status and lines stand
--   2  an approved shift takes no credit sale, pump test, own use, discount or shop sale
--   3  a credit sale its nozzle could not have pumped is refused
--   4  a voucher is billed to a customer once
--   5  a closed shift's meter readings stand; an open shift's can be corrected
-- Run AFTER the seeds (one_station, demo_day: one shift open, one approved).
-- Rolls back.
-- =============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
BEGIN;
SELECT set_config('app.tenant_id', '0a000000-0000-4000-8000-000000000001', true) \gset

CREATE OR REPLACE FUNCTION pg_temp.refused(p_sql text, p_code text) RETURNS boolean
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN false;
EXCEPTION WHEN check_violation THEN
  IF SQLERRM NOT LIKE p_code || '%' THEN RAISE; END IF;
  RETURN true;
END $$;

DO $$
DECLARE
  c_t    uuid := '0a000000-0000-4000-8000-000000000001';
  c_site uuid := '0b000000-0000-4000-8000-000000000001';
  c_sup  uuid := '10000000-0000-4000-8000-000000000002';
  c_cust uuid := '12000000-0000-4000-8000-000000000001';
  v_open uuid; v_done uuid; v_tank uuid; v_prod uuid; v_del uuid;
  v_nz uuid; v_att uuid; v_nprod uuid; v_price numeric; v_read bigint;
BEGIN
  PERFORM set_config('app.staff_id', c_sup::text, true);
  SELECT id INTO v_open FROM shift WHERE site_id = c_site AND state = 'OPEN' LIMIT 1;
  SELECT id INTO v_done FROM shift WHERE site_id = c_site AND state = 'APPROVED' ORDER BY opened_at DESC LIMIT 1;
  IF v_open IS NULL OR v_done IS NULL THEN RAISE EXCEPTION 'CLOSED: the seeds need an open and an approved shift'; END IF;
  SELECT id, product_id INTO v_tank, v_prod FROM tank WHERE site_id = c_site ORDER BY code LIMIT 1;
  SELECT na.nozzle_id, na.attendant_id, t.product_id INTO v_nz, v_att, v_nprod
    FROM nozzle_assignment na JOIN nozzle n ON n.id = na.nozzle_id JOIN tank t ON t.id = n.tank_id
   WHERE na.shift_id = v_open AND na.state = 'ACTIVE' ORDER BY n.code LIMIT 1;
  v_price := fn_shift_price(v_open, v_nprod);

  -- 1
  INSERT INTO delivery (tenant_id, site_id, delivery_note_no, status, seals_intact, arrived_at,
                        decant_ended_at, decant_shift_id, received_by)
  VALUES (c_t, c_site, 'DN-CLOSED-1', 'RECEIVED', true, now(), now(), v_done, c_sup) RETURNING id INTO v_del;
  INSERT INTO delivery_line (tenant_id, delivery_id, tank_id, product_id, loaded_litres, received_litres, unit_cost)
  VALUES (c_t, v_del, v_tank, v_prod, 5000, 4990, 4200);
  IF NOT pg_temp.refused(format('UPDATE delivery SET status = %L WHERE id = %L', 'DECANTING', v_del), 'ALREADY_RECEIVED')
     OR NOT pg_temp.refused(format('UPDATE delivery_line SET received_litres = 9980 WHERE delivery_id = %L', v_del), 'ALREADY_RECEIVED') THEN
    RAISE EXCEPTION 'CLOSED 1: a received truck was set to be received again';
  END IF;
  RAISE NOTICE 'ok  1: a received truck cannot be received again';

  -- 2
  IF NOT pg_temp.refused(format($q$INSERT INTO credit_sale (tenant_id, site_id, shift_id, customer_id, staff_id,
         nozzle_id, product_id, litres, unit_price, amount, voucher_no)
         VALUES (%L, %L, %L, %L, %L, %L, %L, 5, 5000, 25000, 'LATE-1')$q$, c_t, c_site, v_done, c_cust, c_sup, v_nz, v_nprod), 'SHIFT_NOT_OPEN')
     OR NOT pg_temp.refused(format($q$INSERT INTO pump_test (tenant_id, site_id, shift_id, nozzle_id, can_size_litres,
         measured_litres, returned_to_tank, tested_by) VALUES (%L, %L, %L, %L, 20, 20, true, %L)$q$,
         c_t, c_site, v_done, v_nz, c_sup), 'SHIFT_NOT_OPEN')
     OR NOT pg_temp.refused(format($q$INSERT INTO own_use (tenant_id, site_id, shift_id, tank_id, litres, purpose, authorised_by)
         VALUES (%L, %L, %L, %L, 5, 'GENERATOR', %L)$q$, c_t, c_site, v_done, v_tank, c_sup), 'SHIFT_NOT_OPEN') THEN
    RAISE EXCEPTION 'CLOSED 2: an approved shift took a late entry';
  END IF;
  RAISE NOTICE 'ok  2: an approved shift takes no credit sale, pump test or own use';

  -- 2b (19 Dec): a manager's discount and a shop sale were still taken by an
  -- approved shift, which changes the attendant's cash after the cash-up.
  IF NOT pg_temp.refused(format($q$INSERT INTO discount_grant (tenant_id, site_id, shift_id, staff_id, amount, litres,
         reason, authorised_by) VALUES (%L, %L, %L, %L, 1000, 5, 'Late discount', %L)$q$,
         c_t, c_site, v_done, v_att, c_sup), 'SHIFT_NOT_OPEN')
     OR NOT pg_temp.refused(format($q$INSERT INTO dry_sale (tenant_id, site_id, shift_id, seller_id, receipt_no,
         total_amount, currency, recorded_by) VALUES (%L, %L, %L, %L, 'LATE-SHOP-1', 1000, 'UGX', %L)$q$,
         c_t, c_site, v_done, c_sup, c_sup), 'SHIFT_NOT_OPEN') THEN
    RAISE EXCEPTION 'CLOSED 2b: an approved shift took a late discount or shop sale';
  END IF;
  INSERT INTO discount_grant (tenant_id, site_id, shift_id, staff_id, amount, litres, reason, authorised_by)
  VALUES (c_t, c_site, v_open, v_att, 1000, 5, 'Fleet discount on the open shift', c_sup);
  RAISE NOTICE 'ok  2b: an approved shift takes no discount or shop sale; the open shift still does';

  -- 3
  IF NOT pg_temp.refused(format($q$INSERT INTO credit_sale (tenant_id, site_id, shift_id, customer_id, staff_id, attendant_id,
         nozzle_id, product_id, litres, unit_price, amount, voucher_no)
         VALUES (%L, %L, %L, %L, %L, %L, %L, %L, 999999, %s, %s, 'HUGE-1')$q$,
         c_t, c_site, v_open, c_cust, c_sup, v_att, v_nz, v_nprod, v_price, round(999999 * v_price, 2)), 'CREDIT_SALE_IMPLAUSIBLE') THEN
    RAISE EXCEPTION 'CLOSED 3: 999,999 L on credit from one nozzle went in';
  END IF;
  RAISE NOTICE 'ok  3: a credit sale its nozzle could not have pumped is refused';

  -- 4
  INSERT INTO credit_sale (tenant_id, site_id, shift_id, customer_id, staff_id, attendant_id,
                           nozzle_id, product_id, litres, unit_price, amount, voucher_no)
  VALUES (c_t, c_site, v_open, c_cust, c_sup, v_att, v_nz, v_nprod, 5, v_price, round(5 * v_price, 2), 'V-DUP-1');
  IF NOT pg_temp.refused(format($q$INSERT INTO credit_sale (tenant_id, site_id, shift_id, customer_id, staff_id, attendant_id,
         nozzle_id, product_id, litres, unit_price, amount, voucher_no)
         VALUES (%L, %L, %L, %L, %L, %L, %L, %L, 5, %s, %s, ' v-dup-1 ')$q$,
         c_t, c_site, v_open, c_cust, c_sup, v_att, v_nz, v_nprod, v_price, round(5 * v_price, 2)), 'DUPLICATE_VOUCHER') THEN
    RAISE EXCEPTION 'CLOSED 4: the same voucher was billed twice';
  END IF;
  RAISE NOTICE 'ok  4: a voucher is billed to a customer once (case and spaces ignored)';

  -- 5
  SELECT id INTO v_read FROM meter_reading WHERE shift_id = v_done AND NOT is_opening LIMIT 1;
  IF NOT pg_temp.refused(format('UPDATE meter_reading SET volume_totalizer = volume_totalizer + 1 WHERE id = %s', v_read), 'READING_CLOSED') THEN
    RAISE EXCEPTION 'CLOSED 5: a closed shift''s meter reading changed';
  END IF;
  SELECT id INTO v_read FROM meter_reading WHERE shift_id = v_open LIMIT 1;
  UPDATE meter_reading SET volume_totalizer = volume_totalizer WHERE id = v_read;   -- unchanged: allowed
  RAISE NOTICE 'ok  5: a closed shift''s meter readings stand';
END $$;

ROLLBACK;
