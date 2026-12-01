-- =============================================================================
-- FCMS v2 -- test/truck_gain_loss.sql
--
-- A truck by the company's rule (810). Run after the seeds and scenarios (an
-- open shift is needed). Rolls back.
--
--   GAIN  note 5,000 L at 20 C; dips +5,030 with 10 L sold during the offload:
--         5,040 L went in. Stock +5,040 L, worth 5,000 L at cost; the supplier
--         is owed 5,000 L; nobody owes anything; the statement shows +40 L.
--   LOSS  note 5,000 L; dips +4,950 with 20 L sold: 4,970 L went in. Stock
--         +4,970 L at cost; the supplier is owed 5,000 L; the transporter owes
--         30 L at cost; the statement shows -30 L.
-- =============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
BEGIN;
\set T   '0a000000-0000-4000-8000-000000000001'
\set SUP '10000000-0000-4000-8000-000000000002'
\set TANK '0d000000-0000-4000-8000-000000000001'
SELECT set_config('app.tenant_id', :'T', true) \gset
SELECT set_config('app.staff_id', :'SUP', true) \gset
SELECT id AS shf FROM shift WHERE state = 'OPEN' AND site_id = (SELECT site_id FROM tank WHERE id = :'TANK') LIMIT 1 \gset

CREATE TEMP TABLE truck(note text, before numeric, after numeric, sold numeric);
INSERT INTO truck VALUES ('TRK-GAIN', 1000, 6030, 10), ('TRK-LOSS', 1000, 5950, 20);

DO $$
DECLARE r record; v_d uuid; v_b bigint; v_a bigint;
        v_t uuid := '0a000000-0000-4000-8000-000000000001';
        v_tank uuid := '0d000000-0000-4000-8000-000000000001';
        v_sup uuid := '10000000-0000-4000-8000-000000000002';
BEGIN
  FOR r IN SELECT * FROM truck LOOP
    INSERT INTO delivery (tenant_id, site_id, delivery_note_no, transporter, truck_reg, driver_name, status, arrived_at)
    SELECT v_t, t.site_id, r.note, 'Lakeside Haulage', 'UBJ 123K', 'Test driver', 'ARRIVED', now() FROM tank t WHERE t.id = v_tank
    RETURNING id INTO v_d;
    INSERT INTO delivery_line (tenant_id, delivery_id, tank_id, product_id, loaded_litres, unit_cost, sold_during_decant)
    SELECT v_t, v_d, v_tank, t.product_id, 5000, 4000, r.sold FROM tank t WHERE t.id = v_tank;
    INSERT INTO dip_reading (tenant_id, site_id, tank_id, context, water_dip_mm, product_litres, water_litres, gross_litres, evidence, recorded_by, captured_at)
    SELECT v_t, t.site_id, t.id, 'PRE_DELIVERY', 0, r.before, 0, r.before, 'PENDING', v_sup, now() FROM tank t WHERE t.id = v_tank RETURNING id INTO v_b;
    INSERT INTO dip_reading (tenant_id, site_id, tank_id, context, water_dip_mm, product_litres, water_litres, gross_litres, evidence, recorded_by, captured_at)
    SELECT v_t, t.site_id, t.id, 'POST_DELIVERY', 0, r.after, 0, r.after, 'PENDING', v_sup, now() FROM tank t WHERE t.id = v_tank RETURNING id INTO v_a;
    UPDATE delivery_line SET dip_before_id = v_b, dip_after_id = v_a,
           received_litres = r.after - r.before + r.sold
     WHERE delivery_id = v_d;
    UPDATE delivery SET seals_intact = true, decant_ended_at = now(), status = 'DECANTING' WHERE id = v_d;
  END LOOP;
END $$;
SELECT count(fn_receive_delivery(d.id, :'shf', :'SUP')) AS received FROM delivery d WHERE d.delivery_note_no IN ('TRK-GAIN', 'TRK-LOSS') \gset

DO $$
DECLARE r record; v_stock numeric; v_owed numeric; v_trans numeric; v_qty numeric;
BEGIN
  FOR r IN SELECT d.delivery_note_no AS note, fm.id AS mv, fm.litres, fm.unit_cost
             FROM delivery d JOIN delivery_line dl ON dl.delivery_id = d.id
             JOIN fuel_movement fm ON fm.delivery_line_id = dl.id
            WHERE d.delivery_note_no IN ('TRK-GAIN', 'TRK-LOSS') ORDER BY 1 LOOP
    SELECT SUM(l.amount) FILTER (WHERE a.code = '1200'), SUM(l.qty) FILTER (WHERE a.code = '1200'),
           -SUM(l.amount) FILTER (WHERE a.code = '2010'), COALESCE(SUM(l.amount) FILTER (WHERE a.code = '1180'), 0)
      INTO v_stock, v_qty, v_owed, v_trans
      FROM gl_journal j JOIN gl_line l ON l.journal_id = j.id JOIN gl_account a ON a.id = l.account_id
     WHERE j.source = 'fuel_movement' AND j.source_id = r.mv::text;
    IF r.note = 'TRK-GAIN' THEN
      IF r.litres <> 5040 OR v_qty <> 5040 THEN RAISE EXCEPTION 'FAIL truck gain: % L into stock, % in the books; expected 5,040', r.litres, v_qty; END IF;
      IF v_stock <> 20000000 THEN RAISE EXCEPTION 'FAIL truck gain: stock valued %, expected 20,000,000 (5,000 L paid; 40 L free)', v_stock; END IF;
      IF v_owed <> 20000000 THEN RAISE EXCEPTION 'FAIL truck gain: supplier owed %, expected 20,000,000', v_owed; END IF;
      IF v_trans <> 0 THEN RAISE EXCEPTION 'FAIL truck gain: the transporter charged % for a gain', v_trans; END IF;
      IF abs(r.unit_cost * r.litres - 20000000) > 1 THEN RAISE EXCEPTION 'FAIL truck gain: the movement carries % a litre, not what was paid', r.unit_cost; END IF;
    ELSE
      IF r.litres <> 4970 OR v_qty <> 4970 THEN RAISE EXCEPTION 'FAIL truck loss: % L into stock, % in the books; expected 4,970', r.litres, v_qty; END IF;
      IF v_stock <> 19880000 THEN RAISE EXCEPTION 'FAIL truck loss: stock valued %, expected 19,880,000', v_stock; END IF;
      IF v_owed <> 20000000 THEN RAISE EXCEPTION 'FAIL truck loss: supplier owed %, expected 20,000,000', v_owed; END IF;
      IF v_trans <> 120000 THEN RAISE EXCEPTION 'FAIL truck loss: transporter owes %, expected 120,000 (30 L at 4,000)', v_trans; END IF;
    END IF;
  END LOOP;
  RAISE NOTICE 'PASS  truck: gain free into stock, supplier owed the note, loss owed by the transporter';
END $$;

DO $$
DECLARE g numeric; l numeric; lv numeric; s numeric; n int;
BEGIN
  SELECT SUM(gain_litres), SUM(loss_litres), SUM(loss_value), SUM(sold_during_litres), count(*)
    INTO g, l, lv, s, n
    FROM v_truck_statement WHERE delivery_note_no IN ('TRK-GAIN', 'TRK-LOSS') AND truck_reg = 'UBJ123K';
  IF n <> 2 OR g <> 40 OR l <> 30 OR lv <> 120000 OR s <> 30 THEN
    RAISE EXCEPTION 'FAIL truck statement: % lines, gain %, loss % worth %, sold during %; expected 2, 40, 30, 120,000, 30', n, g, l, lv, s;
  END IF;
  RAISE NOTICE 'PASS  truck statement: one truck, its gain and its loss, the loss priced';
END $$;
DO $$
BEGIN
  INSERT INTO transporter (tenant_id, name) VALUES ('0a000000-0000-4000-8000-000000000001', 'Lakeside Haulage');
  BEGIN
    INSERT INTO transporter (tenant_id, name) VALUES ('0a000000-0000-4000-8000-000000000001', '  lakeside   HAULAGE ');
    RAISE EXCEPTION 'FAIL transporters: one transporter listed twice under another spelling of its name';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  RAISE NOTICE 'PASS  transporters: one name, one debtor';
END $$;
ROLLBACK;
