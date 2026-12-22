-- =============================================================================
-- 1260: head office sets a floor per product; a depot load below it waits for
-- head office: no load below the floor without an approved request for that
-- customer, product and price, used once. Rolls back.
-- =============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
BEGIN;
SET LOCAL ROLE fcms_app;   -- the app's own login: proves the ledger postings work for it
SELECT set_config('app.tenant_id', '0a000000-0000-4000-8000-000000000001', true) \gset
DO $$
DECLARE
  c_ho   uuid := '10000000-0000-4000-8000-0000000000a1';
  c_dsup uuid := '10000000-0000-4000-8000-0000000000d2';
  c_mgr  uuid := (SELECT id FROM staff WHERE employee_no = 'MGR01');
  c_cust uuid := '12000000-0000-4000-8000-000000000001';
  v_tank uuid := (SELECT id FROM tank WHERE code = 'D2-AGO');
  v_site uuid; v_prod uuid; v_req uuid; v_bs uuid;
BEGIN
  SELECT site_id, product_id INTO v_site, v_prod FROM tank WHERE id = v_tank;
  PERFORM set_config('app.staff_id', c_dsup::text, true);
  BEGIN
    PERFORM fn_set_floor_price(v_prod, NULL, 5000, c_mgr);
    RAISE EXCEPTION 'FLOOR 1: a station manager set a floor price';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM fn_set_floor_price(v_prod, NULL, 5000, c_ho);
  IF fn_floor_price(v_prod, v_site) <> 5000 THEN RAISE EXCEPTION 'FLOOR 2: floor is %', fn_floor_price(v_prod, v_site); END IF;
  RAISE NOTICE 'ok 1: only head office sets the floor (5,000)';

  BEGIN
    INSERT INTO bulk_sale (tenant_id, site_id, tank_id, product_id, customer_id, invoice_no, truck_reg,
                           metered_litres, litres, basis, unit_price, amount, unit_cost, payment_terms, recorded_by)
    VALUES ('0a000000-0000-4000-8000-000000000001', v_site, v_tank, v_prod, c_cust, 'FL-1', 'UBX 1',
            1000, 1000, 'METER', 4900, 4900000, 4880, 'CREDIT', c_dsup);
    RAISE EXCEPTION 'FLOOR 3: a load below the floor went out with no approval';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'BELOW_FLOOR_NEEDS_APPROVAL%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'ok 2: a load at 4,900 against 5,000 is refused until head office approves';

  BEGIN
    PERFORM fn_request_price(v_site, c_cust, v_prod, 4900, 1000, 'cheap', c_dsup);
    RAISE EXCEPTION 'FLOOR 4: a request with no real reason was taken';
  EXCEPTION WHEN check_violation THEN NULL; END;
  v_req := fn_request_price(v_site, c_cust, v_prod, 4900, 1000, 'Matching a competitor quote for a 30,000 L monthly customer', c_dsup);
  BEGIN
    PERFORM fn_decide_price_request(v_req, true, NULL, c_mgr);
    RAISE EXCEPTION 'FLOOR 5: a station manager approved a price below the floor';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM fn_decide_price_request(v_req, true, 'OK this month', c_ho);
  RAISE NOTICE 'ok 3: the request needs a reason and only head office approves it';

  BEGIN
    INSERT INTO bulk_sale (tenant_id, site_id, tank_id, product_id, customer_id, invoice_no, truck_reg,
                           metered_litres, litres, basis, unit_price, amount, unit_cost, payment_terms, recorded_by, price_request_id)
    VALUES ('0a000000-0000-4000-8000-000000000001', v_site, v_tank, v_prod, c_cust, 'FL-2', 'UBX 1',
            1000, 1000, 'METER', 4800, 4800000, 4880, 'CREDIT', c_dsup, v_req);
    RAISE EXCEPTION 'FLOOR 6: an approval for 4,900 let a load go at 4,800';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'PRICE_REQUEST_DOES_NOT_MATCH%' THEN RAISE; END IF;
  END;
  INSERT INTO bulk_sale (tenant_id, site_id, tank_id, product_id, customer_id, invoice_no, truck_reg,
                         metered_litres, litres, basis, unit_price, amount, unit_cost, payment_terms, recorded_by, price_request_id)
  VALUES ('0a000000-0000-4000-8000-000000000001', v_site, v_tank, v_prod, c_cust, 'FL-3', 'UBX 1',
          1000, 1000, 'METER', 4900, 4900000, 4880, 'CREDIT', c_dsup, v_req) RETURNING id INTO v_bs;
  IF (SELECT status FROM price_request WHERE id = v_req) <> 'USED' THEN RAISE EXCEPTION 'FLOOR 7: request not marked used'; END IF;
  BEGIN
    INSERT INTO bulk_sale (tenant_id, site_id, tank_id, product_id, customer_id, invoice_no, truck_reg,
                           metered_litres, litres, basis, unit_price, amount, unit_cost, payment_terms, recorded_by, price_request_id)
    VALUES ('0a000000-0000-4000-8000-000000000001', v_site, v_tank, v_prod, c_cust, 'FL-4', 'UBX 1',
            1000, 1000, 'METER', 4900, 4900000, 4880, 'CREDIT', c_dsup, v_req);
    RAISE EXCEPTION 'FLOOR 8: one approval let two loads out';
  EXCEPTION WHEN check_violation THEN NULL; END;
  RAISE NOTICE 'ok 4: the approved load goes out at the approved price, once';

  INSERT INTO bulk_sale (tenant_id, site_id, tank_id, product_id, customer_id, invoice_no, truck_reg,
                         metered_litres, litres, basis, unit_price, amount, unit_cost, payment_terms, recorded_by)
  VALUES ('0a000000-0000-4000-8000-000000000001', v_site, v_tank, v_prod, c_cust, 'FL-5', 'UBX 1',
          1000, 1000, 'METER', 5100, 5100000, 4880, 'CREDIT', c_dsup);
  RAISE NOTICE 'ok 5: a load at or above the floor needs nothing';
END $$;
ROLLBACK;
