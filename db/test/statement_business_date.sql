-- =============================================================================
-- FCMS v2 -- test/statement_business_date.sql
--
-- A customer's statement goes by the station's day (900). A load at 02:00 in
-- Kampala belongs to the day before -- the night shift that began that
-- evening -- so a statement ending on that day holds it, and one starting on
-- the calendar day does not. Run after the seeds. Rolls back.
-- =============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
BEGIN;
DO $$
DECLARE
  c_site uuid := '0b000000-0000-4000-8000-000000000002';
  c_tank uuid := '0d000000-0000-4000-8000-00000000d002';
  c_mgr  uuid := '10000000-0000-4000-8000-0000000000d1';   -- (1150) the depot's own manager
  c_cust uuid := '12000000-0000-4000-8000-00000000d003';
  v_day  date := current_date - 3;           -- the calendar day of the load
  v_at   timestamptz := (v_day::timestamp + interval '2 hours') AT TIME ZONE 'Africa/Kampala';
  v_bd   date; v_in_prev int; v_in_day int;
BEGIN
  PERFORM set_config('app.tenant_id', '0a000000-0000-4000-8000-000000000001', true);
  PERFORM set_config('app.staff_id', c_mgr::text, true);
  INSERT INTO bulk_sale (tenant_id, site_id, tank_id, product_id, customer_id, invoice_no, truck_reg,
                         metered_litres, litres, basis, unit_price, amount, unit_cost, payment_terms,
                         loaded_at, recorded_by)
  SELECT '0a000000-0000-4000-8000-000000000001', c_site, c_tank, t.product_id, c_cust, 'T-NIGHT', 'UBX 004A',
         1000, 1000, 'METER', 5000, 5000000, 4880, 'CREDIT', v_at, c_mgr
    FROM tank t WHERE t.id = c_tank;

  SELECT business_date INTO v_bd FROM v_credit_statement WHERE customer_id = c_cust AND reference = 'T-NIGHT';
  IF v_bd IS DISTINCT FROM v_day - 1 THEN
    RAISE EXCEPTION 'FAIL: a load at 02:00 on % is dated %, not the night before (%)', v_day, v_bd, v_day - 1;
  END IF;
  -- The statement's own filter (CreditService.FullStatementAsync).
  SELECT count(*) INTO v_in_prev FROM v_credit_statement
   WHERE customer_id = c_cust AND reference = 'T-NIGHT' AND business_date >= v_day - 1 AND business_date <= v_day - 1;
  SELECT count(*) INTO v_in_day FROM v_credit_statement
   WHERE customer_id = c_cust AND reference = 'T-NIGHT' AND business_date >= v_day AND business_date <= v_day;
  IF v_in_prev <> 1 OR v_in_day <> 0 THEN
    RAISE EXCEPTION 'FAIL: the 02:00 load is on the night before''s statement % time(s) and the calendar day''s % time(s)',
      v_in_prev, v_in_day;
  END IF;

  -- A payment to a customer kept company-wide takes head office's day.
  IF fn_customer_business_date(c_cust, v_at) IS DISTINCT FROM v_day - 1 THEN
    RAISE EXCEPTION 'FAIL: a customer''s day for 02:00 is %', fn_customer_business_date(c_cust, v_at);
  END IF;

  RAISE NOTICE 'ok  a load at 02:00 is on the statement of the day before';
END $$;
ROLLBACK;
