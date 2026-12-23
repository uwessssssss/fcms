-- =============================================================================
-- 1270: dry stock given to a named person each shift, counted at the close,
-- shortages charged to them at the selling price; the shift does not close
-- with stock uncounted; write-offs wait for head office's accountant.
-- Runs as the app's own login (fcms_app), so the ledger postings are proved
-- to work for it. Rolls back.
-- =============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
BEGIN;
SET LOCAL ROLE fcms_app;
SELECT set_config('app.tenant_id', '0a000000-0000-4000-8000-000000000001', true) \gset
DO $$
DECLARE
  c_sup  uuid := '10000000-0000-4000-8000-000000000002';
  c_att  uuid := '10000000-0000-4000-8000-000000000013';   -- on nozzle ...0001
  c_shop uuid := '10000000-0000-4000-8000-000000000010';
  c_acc  uuid := '10000000-0000-4000-8000-000000000004';   -- a station accountant
  c_ho   uuid := '10000000-0000-4000-8000-0000000000a1';
  c_item uuid := '11000000-0000-4000-8000-000000000002';   -- 1 L oil at 19,000
  c_noz  uuid := '0f000000-0000-4000-8000-000000000001';
  v_shift uuid; v_site uuid; v_c uuid; v_s uuid; r jsonb; v_owed0 numeric; v_owed numeric;
  v_hand0 numeric; v_w uuid; v_gl numeric;
BEGIN
  PERFORM set_config('app.staff_id', c_sup::text, true);
  SELECT id, site_id INTO v_shift, v_site FROM shift WHERE state = 'OPEN' AND site_id = (SELECT id FROM site WHERE code = 'KIB01');
  v_hand0 := fn_dry_on_hand(c_item, v_site);
  SELECT COALESCE(SUM(amount), 0) INTO v_owed0 FROM staff_shortage WHERE staff_id = c_att;

  BEGIN
    PERFORM fn_issue_dry(v_shift, c_shop, 'NOZZLE_DISPLAY', c_noz, c_item, 5, c_sup);
    RAISE EXCEPTION 'DRY 1: a nozzle display was given to someone not on that nozzle';
  EXCEPTION WHEN check_violation THEN NULL; END;
  v_c := fn_issue_dry(v_shift, c_att, 'NOZZLE_DISPLAY', c_noz, c_item, 10, c_sup);
  v_s := fn_issue_dry(v_shift, c_shop, 'SHOP', NULL, c_item, 6, c_sup);
  RAISE NOTICE 'ok 1: the nozzle display goes to that nozzle''s attendant (10), the shop to its person (6)';

  -- The attendant sells 3 and 5 are counted: 2 missing.
  INSERT INTO dry_sale (id, tenant_id, site_id, shift_id, seller_id, receipt_no, total_amount, currency, recorded_by)
  VALUES ('0d000000-0000-4000-8000-0000000d0001', '0a000000-0000-4000-8000-000000000001', v_site, v_shift, c_att, 'DRY-T1', 57000, 'UGX', c_sup);
  INSERT INTO dry_sale_line (tenant_id, sale_id, item_id, qty, unit_price, line_amount)
  VALUES ('0a000000-0000-4000-8000-000000000001', '0d000000-0000-4000-8000-0000000d0001', c_item, 3, 19000, 57000);

  BEGIN
    PERFORM fn_count_dry_custody(v_c, 5, c_att);
    RAISE EXCEPTION 'DRY 2: an attendant counted their own stock';
  EXCEPTION WHEN check_violation THEN NULL; END;
  r := fn_count_dry_custody(v_c, 5, c_sup);
  IF (r->>'short')::numeric <> 2 OR (r->>'charged')::numeric <> 38000 THEN RAISE EXCEPTION 'DRY 3: %', r; END IF;
  SELECT COALESCE(SUM(amount), 0) INTO v_owed FROM staff_shortage WHERE staff_id = c_att;
  IF v_owed - v_owed0 <> 38000 THEN RAISE EXCEPTION 'DRY 4: the attendant owes % more, not 38,000', v_owed - v_owed0; END IF;
  SELECT COALESCE(SUM(l.amount), 0) INTO v_gl FROM gl_line l JOIN gl_account a ON a.id = l.account_id JOIN gl_journal j ON j.id = l.journal_id
   WHERE a.code = '1110' AND j.source = 'dry_custody' AND j.source_id = v_c::text;
  IF v_gl <> 38000 THEN RAISE EXCEPTION 'DRY 5: staff shortages (1110) went up % for this, not 38,000', v_gl; END IF;
  IF fn_dry_on_hand(c_item, v_site) <> v_hand0 - 2 THEN   -- this test's sale has no SALE_OUT of its own
    RAISE EXCEPTION 'DRY 6: on hand % (expected %)', fn_dry_on_hand(c_item, v_site), v_hand0 - 2;
  END IF;
  RAISE NOTICE 'ok 2: sold 3, counted 5 of 10: 2 short, 38,000 charged to the attendant (staff shortages 1110), the 2 missing leave the shelf';
  RAISE NOTICE 'ok 3: the attendant cannot count their own stock';

  BEGIN
    UPDATE shift SET state = 'DECLARED' WHERE id = v_shift;
    RAISE EXCEPTION 'DRY 7: the shift closed with the shop''s stock uncounted';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'DRY_STOCK_NOT_COUNTED%' THEN RAISE; END IF;
  END;
  r := fn_count_dry_custody(v_s, 6, c_sup);
  IF (r->>'short')::numeric <> 0 OR (r->>'charged')::numeric <> 0 THEN RAISE EXCEPTION 'DRY 8: %', r; END IF;
  RAISE NOTICE 'ok 4: the shift does not close until every lot given out is counted; a full count charges nothing';

  -- Write-offs
  BEGIN
    INSERT INTO dry_movement (tenant_id, site_id, item_id, kind, qty, signed_qty, note, recorded_by)
    VALUES ('0a000000-0000-4000-8000-000000000001', v_site, c_item, 'DAMAGE_OUT', 1, -1, 'Dropped', c_sup);
    RAISE EXCEPTION 'DRY 9: a write-off posted with no approval';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'WRITEOFF_NEEDS_APPROVAL%' THEN RAISE; END IF;
  END;
  v_w := fn_request_dry_writeoff(v_site, c_item, 'DAMAGE_OUT', 1, 'Bottle dropped and split', c_sup);
  BEGIN
    PERFORM fn_decide_dry_writeoff(v_w, true, NULL, c_acc);
    RAISE EXCEPTION 'DRY 10: a station accountant approved a write-off';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  v_hand0 := fn_dry_on_hand(c_item, v_site);
  PERFORM fn_decide_dry_writeoff(v_w, true, 'Seen the photo', c_ho);
  IF fn_dry_on_hand(c_item, v_site) <> v_hand0 - 1 THEN RAISE EXCEPTION 'DRY 11: the approved write-off did not leave the shelf'; END IF;
  RAISE NOTICE 'ok 5: a write-off waits for head office''s accountant; a station accountant is refused; approved, it leaves the shelf';
END $$;
ROLLBACK;
