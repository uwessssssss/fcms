-- =============================================================================
-- FCMS v2 -- test/depot_credit_once.sql
--
-- A depot load on credit is on the customer's account once (880). The load
-- goes through fn_record_bulk_credit, as the depot screen records it, and
-- every place that says what the customer owes must agree with the load less
-- what they paid: the settlement, the ageing, the buckets, the headroom, the
-- statement and the receivables reconciliation. Run after the seeds. Rolls back.
-- =============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
BEGIN;
DO $$
DECLARE
  c_site uuid := '0b000000-0000-4000-8000-000000000002';
  c_tank uuid := '0d000000-0000-4000-8000-00000000d002';
  c_mgr  uuid := '10000000-0000-4000-8000-0000000000d1';   -- (1150) the depot's own manager
  c_cust uuid := '12000000-0000-4000-8000-00000000d003';    -- WHL-03, no seeded loads
  v_bs uuid; v_owed numeric; v_lines int; v_last numeric;
  v_head numeric; v_age numeric; v_buck numeric; v_settle numeric; v_ar numeric;
BEGIN
  PERFORM set_config('app.tenant_id', '0a000000-0000-4000-8000-000000000001', true);
  PERFORM set_config('app.staff_id', c_mgr::text, true);

  INSERT INTO bulk_sale (tenant_id, site_id, tank_id, product_id, customer_id, invoice_no, truck_reg,
                         metered_litres, litres, basis, unit_price, amount, unit_cost, payment_terms, recorded_by)
  SELECT '0a000000-0000-4000-8000-000000000001', c_site, c_tank, t.product_id, c_cust, 'T-ONCE', 'UBX 001A',
         4000, 4000, 'METER', 5000, 20000000, 4880, 'CREDIT', c_mgr
    FROM tank t WHERE t.id = c_tank
  RETURNING id INTO v_bs;
  IF fn_record_bulk_credit(v_bs) IS NULL THEN
    RAISE EXCEPTION 'FAIL: a credit load wrote no credit sale';
  END IF;
  INSERT INTO credit_payment (tenant_id, customer_id, amount, method, reference, received_by)
  VALUES ('0a000000-0000-4000-8000-000000000001', c_cust, 5000000, 'BANK', 'T-ONCE-PAY', c_mgr);

  v_owed := 15000000;   -- 20,000,000 loaded less 5,000,000 paid

  SELECT balance INTO v_head FROM fn_customer_headroom(c_cust);
  SELECT balance INTO v_age  FROM v_credit_ageing WHERE customer_id = c_cust;
  SELECT balance INTO v_buck FROM v_credit_ageing_buckets WHERE customer_id = c_cust;
  SELECT COALESCE(SUM(outstanding), 0) INTO v_settle FROM v_credit_sale_settlement WHERE customer_id = c_cust;
  SELECT subledger INTO v_ar FROM fn_ar_reconciliation(current_date + 1) WHERE customer_id = c_cust;
  SELECT count(*) FILTER (WHERE kind <> 'PAYMENT'),
         (array_agg(running_balance ORDER BY at DESC, kind DESC))[1]
    INTO v_lines, v_last FROM v_credit_statement WHERE customer_id = c_cust;

  IF v_head   <> v_owed THEN RAISE EXCEPTION 'FAIL: headroom balance % (owes %)', v_head, v_owed; END IF;
  IF v_age    <> v_owed THEN RAISE EXCEPTION 'FAIL: ageing balance % (owes %)', v_age, v_owed; END IF;
  IF v_buck   <> v_owed THEN RAISE EXCEPTION 'FAIL: ageing buckets % (owes %)', v_buck, v_owed; END IF;
  IF v_settle <> v_owed THEN RAISE EXCEPTION 'FAIL: settlement outstanding % (owes %)', v_settle, v_owed; END IF;
  IF v_ar     <> v_owed THEN RAISE EXCEPTION 'FAIL: receivables subledger % (owes %)', v_ar, v_owed; END IF;
  IF v_lines  <> 1      THEN RAISE EXCEPTION 'FAIL: the load is on the statement % times', v_lines; END IF;
  IF v_last   <> v_owed THEN RAISE EXCEPTION 'FAIL: statement ends at % (owes %)', v_last, v_owed; END IF;

  RAISE NOTICE 'ok  a credit depot load is on the account once: owes % everywhere', v_owed;

  -- The limit: 25,000,000 less 15,000,000 owed leaves 10,000,000. A load of
  -- exactly that is allowed; one shilling more is refused.
  INSERT INTO bulk_sale (tenant_id, site_id, tank_id, product_id, customer_id, invoice_no, truck_reg,
                         metered_litres, litres, basis, unit_price, amount, unit_cost, payment_terms, recorded_by)
  SELECT '0a000000-0000-4000-8000-000000000001', c_site, c_tank, t.product_id, c_cust, 'T-EDGE', 'UBX 002A',
         2000, 2000, 'METER', 5000, 10000000, 4880, 'CREDIT', c_mgr
    FROM tank t WHERE t.id = c_tank
  RETURNING id INTO v_bs;
  PERFORM fn_record_bulk_credit(v_bs);
  INSERT INTO bulk_sale (tenant_id, site_id, tank_id, product_id, customer_id, invoice_no, truck_reg,
                         metered_litres, litres, basis, unit_price, amount, unit_cost, payment_terms, recorded_by)
  SELECT '0a000000-0000-4000-8000-000000000001', c_site, c_tank, t.product_id, c_cust, 'T-OVER', 'UBX 003A',
         1, 1, 'METER', 1, 1, 4880, 'CREDIT', c_mgr
    FROM tank t WHERE t.id = c_tank
  RETURNING id INTO v_bs;
  BEGIN
    PERFORM fn_record_bulk_credit(v_bs);
    RAISE EXCEPTION 'FAIL: a load past the limit was allowed';
  EXCEPTION WHEN check_violation THEN
    RAISE NOTICE 'ok  a load up to the headroom is allowed; one past it is refused';
  END;
END $$;
ROLLBACK;
