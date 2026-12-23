-- =============================================================================
-- 1240: a short truck, once head office approves it, is a deduction from its
-- transporter; head office clears it (deducted, paid or waived), never more
-- than is owed; the offloading report shows the expected reading.
-- Run AFTER the seeds (one_station). Rolls back.
-- =============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
BEGIN;
SET LOCAL ROLE fcms_app;   -- the app's own login: proves the ledger postings work for it
SELECT set_config('app.tenant_id', '0a000000-0000-4000-8000-000000000001', true) \gset
DO $$
DECLARE
  c_t    uuid := '0a000000-0000-4000-8000-000000000001';
  c_site uuid := '0b000000-0000-4000-8000-000000000001';
  c_sup  uuid := '10000000-0000-4000-8000-000000000002';
  c_ho   uuid := '10000000-0000-4000-8000-0000000000a1';
  c_mgr  uuid := '10000000-0000-4000-8000-000000000001';
  v_tank uuid; v_prod uuid; v_shift uuid; v_del uuid; v_tr uuid; v_left numeric; v_exp numeric; v_1180 numeric;
BEGIN
  SELECT id, product_id INTO v_tank, v_prod FROM tank WHERE site_id = c_site ORDER BY code LIMIT 1;
  SELECT id INTO v_shift FROM shift WHERE site_id = c_site ORDER BY opened_at DESC LIMIT 1;
  INSERT INTO transporter (tenant_id, name) VALUES (c_t, 'Deduction Test Haulage') RETURNING id INTO v_tr;
  INSERT INTO delivery (tenant_id, site_id, delivery_note_no, truck_reg, transporter, transporter_id, status,
                        seals_intact, arrived_at, decant_ended_at, decant_shift_id, received_by)
  VALUES (c_t, c_site, 'DN-DEDUCT-1', 'UBK 002B', 'Deduction Test Haulage', v_tr, 'RECEIVED', true, now(), now(), v_shift, c_sup)
  RETURNING id INTO v_del;
  INSERT INTO delivery_line (tenant_id, delivery_id, tank_id, product_id, loaded_litres, received_litres, unit_cost)
  VALUES (c_t, v_del, v_tank, v_prod, 5000, 4950, 4000);      -- 50 L short at 4,000: 200,000 owed

  SELECT awaiting_approval, to_deduct INTO v_exp, v_left FROM v_transporter_balance WHERE transporter_id = v_tr;
  IF v_exp <> 200000 OR v_left <> 0 THEN RAISE EXCEPTION 'DEDUCT 1: before approval: waiting %, to deduct %', v_exp, v_left; END IF;
  RAISE NOTICE 'ok 1: a short truck waits for approval before it is a deduction';

  PERFORM set_config('app.staff_id', c_ho::text, true);
  PERFORM fn_approve_delivery(v_del, c_ho, 'Short 50 L, deduct from the transporter');
  SELECT to_deduct INTO v_left FROM v_transporter_balance WHERE transporter_id = v_tr;
  IF v_left <> 200000 THEN RAISE EXCEPTION 'DEDUCT 2: approved, to deduct %', v_left; END IF;
  RAISE NOTICE 'ok 2: approved by head office, 200,000 to deduct';

  BEGIN
    PERFORM fn_settle_transporter(v_tr, 'DEDUCTED', 50000, 'PV-001', NULL, c_mgr);
    RAISE EXCEPTION 'DEDUCT 3: a station manager cleared a transporter debt';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM fn_settle_transporter(v_tr, 'DEDUCTED', 250000, 'PV-001', NULL, c_ho);
    RAISE EXCEPTION 'DEDUCT 3: more than owed was cleared';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'MORE_THAN_OWED%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'ok 3: only head office clears it, and never more than is owed';

  PERFORM fn_settle_transporter(v_tr, 'DEDUCTED', 150000, 'PV-001', 'Off the December haulage bill', c_ho);
  PERFORM fn_settle_transporter(v_tr, 'WAIVED', 50000, 'HO-MEMO-7', 'Seal intact, meter at depot doubted', c_ho);
  SELECT to_deduct INTO v_left FROM v_transporter_balance WHERE transporter_id = v_tr;
  IF v_left <> 0 THEN RAISE EXCEPTION 'DEDUCT 4: left %', v_left; END IF;
  SELECT COALESCE(SUM(l.amount), 0) INTO v_1180 FROM gl_line l JOIN gl_account a ON a.id = l.account_id
    JOIN gl_journal j ON j.id = l.journal_id
   WHERE a.code = '1180' AND j.source = 'transporter_settlement'
     AND j.source_id IN (SELECT id::text FROM transporter_settlement WHERE transporter_id = v_tr);
  IF v_1180 <> -200000 THEN RAISE EXCEPTION 'DEDUCT 4: 1180 cleared by %', v_1180; END IF;
  RAISE NOTICE 'ok 4: deducted 150,000 and waived 50,000; nothing left; 200,000 off what transporters owe (1180)';

  SELECT expected_after_litres INTO v_exp FROM v_truck_statement WHERE delivery_id = v_del;
  RAISE NOTICE 'ok 5: the offloading report has the expected reading column (% here: no dips on this test truck)', COALESCE(v_exp::text, 'none');
END $$;
ROLLBACK;
