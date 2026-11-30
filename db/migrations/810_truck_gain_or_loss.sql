-- =============================================================================
-- FCMS v2 -- 810_truck_gain_or_loss.sql
--
-- A truck is judged by its delivery note's quantity at 20 C against what went
-- into the tank, as the company asked:
--
--   into the tank   dip after, less dip before, plus what the tank's nozzles
--                   sold while the truck was offloading (the dips miss it);
--   a GAIN          the supplier is owed the note's quantity; the extra litres
--                   go into stock at no cost, so the next shift's dips agree
--                   with the books and the gain shows on the truck statement;
--   a LOSS          stock takes the litres that went in; the supplier is still
--                   owed the note's quantity; every litre short is owed by the
--                   transporter (1180), not written off.
--
-- Dips are compared as measured, not corrected to 20 C: the company's choice.
-- =============================================================================

-- What the tank's nozzles sold during the offload: in the tank, and gone again
-- before the second dip.
ALTER TABLE delivery_line
  ADD COLUMN IF NOT EXISTS sold_during_decant numeric(12,3) NOT NULL DEFAULT 0
    CHECK (sold_during_decant >= 0);
COMMENT ON COLUMN delivery_line.sold_during_decant IS
  'Litres sold from this tank while the truck offloaded. Received = dip after - dip before + this.';
COMMENT ON COLUMN delivery_line.loaded_litres IS
  'The delivery note''s quantity at 20 C: what the supplier bills and the truck answers for.';

-- The transporter's debt for short deliveries.
INSERT INTO gl_account (tenant_id, code, name, type, control)
SELECT t.id, '1180', 'Owed by transporters (short deliveries)', 'ASSET'::gl_account_type, NULL FROM tenant t
ON CONFLICT (tenant_id, code) DO NOTHING;

-- A company made later gets it with the rest of its chart. Restated whole:
-- CREATE OR REPLACE resets SECURITY DEFINER and search_path, so they follow.
CREATE OR REPLACE FUNCTION trg_tenant_chart() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM fn_gl_seed_chart(NEW.id);
  INSERT INTO gl_account (tenant_id, code, name, type, control)
  VALUES (NEW.id, '1180', 'Owed by transporters (short deliveries)', 'ASSET', NULL)
  ON CONFLICT (tenant_id, code) DO NOTHING;
  RETURN NEW;
END $$;
ALTER FUNCTION trg_tenant_chart() OWNER TO fcms_ledger;
ALTER FUNCTION trg_tenant_chart() SECURITY DEFINER;
ALTER FUNCTION trg_tenant_chart() SET search_path = public, pg_temp;

-- ---------------------------------------------------------------------------
-- Receiving: the stock movement carries the value paid, so every cost
-- calculation (the books, the moving average, a loss's value) sees gain litres
-- as free. The flags are as before.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_receive_delivery(
  p_delivery_id uuid, p_shift_id uuid, p_actor uuid
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_d delivery%ROWTYPE; v_pol tenant_policy%ROWTYPE;
  v_line record; v_n int := 0; v_total numeric := 0; v_pct numeric;
  v_in numeric; v_cost numeric;
BEGIN
  SELECT * INTO v_d FROM delivery WHERE id = p_delivery_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'UNKNOWN_DELIVERY: %', p_delivery_id USING ERRCODE='no_data_found';
  END IF;
  IF v_d.status = 'RECEIVED' THEN
    RAISE EXCEPTION 'ALREADY_RECEIVED: delivery % is already in the ledger', v_d.delivery_note_no
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO v_pol FROM tenant_policy WHERE tenant_id = v_d.tenant_id;

  FOR v_line IN SELECT * FROM delivery_line WHERE delivery_id = p_delivery_id
  LOOP
    IF v_line.received_litres IS NULL THEN
      RAISE EXCEPTION
        'DELIVERY_NOT_DIPPED: a tank on % has no received quantity. Dip before '
        'and after the decant -- the delivery note is a claim, the dip is evidence.',
        v_d.delivery_note_no USING ERRCODE = 'check_violation';
    END IF;

    v_in := v_line.received_litres - v_line.rejected_litres;
    IF v_in > 0 THEN
      -- On a gain the litres in are worth what was paid for the note's quantity.
      v_cost := CASE WHEN v_line.unit_cost IS NOT NULL AND v_line.loaded_litres IS NOT NULL
                          AND v_in > v_line.loaded_litres
                     THEN round(v_line.unit_cost * v_line.loaded_litres / v_in, 4)
                     ELSE v_line.unit_cost END;
      INSERT INTO fuel_movement (
        tenant_id, site_id, tank_id, product_id, shift_id, kind,
        litres, signed_litres, unit_cost, delivery_line_id, occurred_at, recorded_by)
      VALUES (
        v_d.tenant_id, v_d.site_id, v_line.tank_id, v_line.product_id, p_shift_id,
        'DELIVERY_IN', v_in, v_in, v_cost, v_line.id,
        COALESCE(v_d.decant_ended_at, now()), p_actor);
      v_n := v_n + 1;
      v_total := v_total + v_in;
    END IF;

    v_pct := CASE WHEN v_line.loaded_litres > 0
                  THEN abs(v_line.transit_variance) / v_line.loaded_litres * 100 END;
    IF v_pct IS NOT NULL AND v_pct > v_pol.transit_loss_pct THEN
      PERFORM fn_raise_flag(v_d.tenant_id, v_d.site_id, p_shift_id,
        'delivery_line', v_line.id::text, 'TRANSIT_LOSS', 'CRITICAL',
        jsonb_build_object('note', v_d.delivery_note_no, 'truck', v_d.truck_reg,
          'loaded', v_line.loaded_litres, 'received', v_line.received_litres,
          'variance', v_line.transit_variance, 'pct', round(v_pct,4)));
    END IF;
  END LOOP;

  IF NOT COALESCE(v_d.seals_intact, TRUE) THEN
    PERFORM fn_raise_flag(v_d.tenant_id, v_d.site_id, p_shift_id,
      'delivery', p_delivery_id::text, 'SEALS_BROKEN', 'CRITICAL',
      jsonb_build_object('note', v_d.delivery_note_no, 'truck', v_d.truck_reg));
  END IF;

  UPDATE delivery
     SET status = 'RECEIVED', decant_shift_id = p_shift_id, received_by = p_actor,
         settle_until = COALESCE(decant_ended_at, now())
                        + (v_pol.post_decant_settle_min || ' minutes')::interval
   WHERE id = p_delivery_id;

  RETURN jsonb_build_object('delivery_id', p_delivery_id, 'lines', v_n,
                            'litres_received', v_total);
END $$;

-- ---------------------------------------------------------------------------
-- The books: a truck's delivery as above.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_gl_post_fuel_movement(p_id bigint) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE m fuel_movement%ROWTYPE; dl delivery_line%ROWTYPE; d delivery%ROWTYPE; st stock_transfer%ROWTYPE;
        v_avg numeric; v_val numeric; v_lines jsonb; v_memo text;
        v_billed numeric; v_cost numeric; v_paid numeric;
BEGIN
  SELECT * INTO m FROM fuel_movement WHERE id = p_id;
  -- In-shift litres post with their shift.
  IF m.kind IN ('METER_OUT', 'TEST_RETURN_IN', 'RTT_IN') THEN RETURN NULL; END IF;
  -- (700) Correcting an in-shift row is the fuel ledger's fix alone: the
  -- shift's journal already brought the books to that close's dip.
  IF m.kind = 'CORRECTION' AND EXISTS (SELECT 1 FROM fuel_movement o WHERE o.id = m.corrects_id
                                         AND o.kind IN ('METER_OUT', 'TEST_RETURN_IN', 'RTT_IN')) THEN
    RETURN NULL;
  END IF;

  IF m.kind = 'OPENING_BALANCE' THEN
    v_val := round(m.litres * COALESCE(m.unit_cost, 0), 2);
    v_lines := jsonb_build_array(
      jsonb_build_object('code', '1200', 'amount', v_val, 'qty', m.signed_litres, 'tank_id', m.tank_id, 'product_id', m.product_id),
      jsonb_build_object('code', '3000', 'amount', -v_val, 'memo', 'Opening fuel stock'));
    v_memo := 'Opening fuel stock, ' || m.litres || ' L';

  ELSIF m.kind = 'DELIVERY_IN' THEN
    SELECT * INTO dl FROM delivery_line WHERE id = m.delivery_line_id;
    SELECT * INTO d FROM delivery WHERE id = dl.delivery_id;
    -- (810) The company's rule for a truck:
    --   owed to the supplier   the delivery note's quantity at 20 C, at its cost;
    --   into stock             every litre that went in, valued at what was paid:
    --                          on a gain the extra litres come in free;
    --   short                  the litres the note claims and the tank never got,
    --                          at cost, owed by the transporter (1180).
    v_billed := COALESCE(dl.loaded_litres, m.litres);
    v_cost := COALESCE(dl.unit_cost, m.unit_cost, 0);
    v_paid := LEAST(m.litres, v_billed);
    v_lines := jsonb_build_array(
      jsonb_build_object('code', '1200', 'amount', round(v_paid * v_cost, 2), 'qty', m.signed_litres,
                         'tank_id', m.tank_id, 'product_id', m.product_id),
      jsonb_build_object('code', '2010', 'amount', -round(v_billed * v_cost, 2),
                         'supplier_id', d.supplier_id, 'memo', 'Delivery ' || d.delivery_note_no));
    IF round(v_billed * v_cost, 2) <> round(v_paid * v_cost, 2) THEN
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', '1180',
        'amount', round(v_billed * v_cost, 2) - round(v_paid * v_cost, 2),
        'memo', 'Short ' || (v_billed - v_paid) || ' L: truck ' || COALESCE(d.truck_reg, '?')
                || ', ' || COALESCE(NULLIF(d.transporter, ''), 'transporter not named')));
    END IF;
    v_memo := 'Delivery ' || d.delivery_note_no || ' received';

  ELSIF m.stock_transfer_id IS NOT NULL THEN
    SELECT * INTO st FROM stock_transfer WHERE id = m.stock_transfer_id;
    v_val := round(m.litres * COALESCE(st.unit_cost, fn_gl_tank_avg(m.tank_id)), 2) * sign(m.signed_litres);
    -- Each site's books balance: the sending site holds a claim in transit,
    -- the receiving site owes it; across the company 2200 nets to zero.
    v_lines := jsonb_build_array(
      jsonb_build_object('code', '1200', 'amount', v_val, 'qty', m.signed_litres, 'tank_id', m.tank_id, 'product_id', m.product_id),
      jsonb_build_object('code', '2200', 'amount', -v_val, 'site_id', m.site_id, 'memo', 'Transfer ' || COALESCE(st.reference, '')));
    v_memo := 'Transfer ' || COALESCE(st.reference, '') || CASE WHEN m.signed_litres > 0 THEN ' in' ELSE ' out' END;

  ELSIF m.bulk_sale_id IS NOT NULL THEN
    v_avg := fn_gl_tank_avg(m.tank_id);
    v_val := round(m.litres * v_avg, 2);
    v_lines := jsonb_build_array(
      jsonb_build_object('code', '1200', 'amount', -v_val, 'qty', m.signed_litres, 'tank_id', m.tank_id, 'product_id', m.product_id),
      jsonb_build_object('code', '5000', 'amount', v_val, 'product_id', m.product_id, 'memo', 'Depot bulk sale'));
    v_memo := 'Depot bulk sale: cost of sales';

  ELSE
    -- Water drawn, stock-take adjustments, corrections, own-use draws: at
    -- average cost, to stock gains and losses (own use to its own account).
    v_avg := fn_gl_tank_avg(m.tank_id);
    v_val := round(m.signed_litres * v_avg, 2);
    v_lines := jsonb_build_array(
      jsonb_build_object('code', '1200', 'amount', v_val, 'qty', m.signed_litres, 'tank_id', m.tank_id, 'product_id', m.product_id),
      jsonb_build_object('code', CASE WHEN m.bulk_draw_id IS NOT NULL THEN '6200' ELSE '5100' END,
                         'amount', -v_val, 'product_id', m.product_id, 'memo', m.kind::text));
    v_memo := initcap(replace(m.kind::text, '_', ' '));
  END IF;
  RETURN fn_gl_post(m.tenant_id, m.site_id, 'fuel_movement', p_id::text, m.occurred_at, v_memo, v_lines);
END $$;

-- CREATE OR REPLACE reset these; the books are written by their owner only (650).
ALTER FUNCTION fn_gl_post_fuel_movement(bigint) OWNER TO fcms_ledger;
ALTER FUNCTION fn_gl_post_fuel_movement(bigint) SECURITY DEFINER;
ALTER FUNCTION fn_gl_post_fuel_movement(bigint) SET search_path = public, pg_temp;


-- ---------------------------------------------------------------------------
-- The books' controls: what a supplier delivered is the note's quantity at the
-- line's price (control 9), whatever the stock movement carries.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_gl_controls(p_as_of date)
RETURNS TABLE (control text, detail text, ledger numeric, record numeric, difference numeric, unit text)
LANGUAGE sql STABLE AS $$
  WITH cut AS (SELECT ((p_as_of + 1)::timestamp AT TIME ZONE 'Africa/Kampala') AS t),
  gl AS (
    SELECT a.code, l.*, j.posting_date FROM gl_line l
      JOIN gl_journal j ON j.id = l.journal_id JOIN gl_account a ON a.id = l.account_id
     WHERE j.posting_date <= p_as_of)
  -- 1. The books balance.
  SELECT 'Trial balance', 'debits less credits', COALESCE((SELECT SUM(amount) FROM gl), 0), 0::numeric,
         COALESCE((SELECT SUM(amount) FROM gl), 0), fn_tenant_currency()
  UNION ALL
  -- 2. Receivables: the control account against the customers' accounts.
  SELECT 'Receivables (1100)', 'against every customer''s account',
         (SELECT COALESCE(SUM(ledger), 0) FROM fn_ar_reconciliation(p_as_of)),
         (SELECT COALESCE(SUM(subledger), 0) FROM fn_ar_reconciliation(p_as_of)),
         (SELECT COALESCE(SUM(difference), 0) FROM fn_ar_reconciliation(p_as_of)), fn_tenant_currency()
  UNION ALL
  -- 3. Staff shortages: the control account against what is still owed.
  SELECT 'Staff shortages (1110)', 'against shortages less recoveries',
         COALESCE((SELECT SUM(amount) FROM gl WHERE code = '1110'), 0),
         COALESCE((SELECT SUM(ss.amount) FROM staff_shortage ss, cut WHERE ss.created_at < cut.t), 0)
       - COALESCE((SELECT SUM(sr.amount) FROM shortage_recovery sr, cut WHERE sr.recovered_at < cut.t), 0),
         COALESCE((SELECT SUM(amount) FROM gl WHERE code = '1110'), 0)
       - (COALESCE((SELECT SUM(ss.amount) FROM staff_shortage ss, cut WHERE ss.created_at < cut.t), 0)
        - COALESCE((SELECT SUM(sr.amount) FROM shortage_recovery sr, cut WHERE sr.recovered_at < cut.t), 0)), fn_tenant_currency()
  UNION ALL
  -- 4. Fuel stock: the ledger's litres in each tank against its last dip.
  SELECT 'Fuel stock (1200)', t.code || ' litres against the last dip',
         COALESCE((SELECT SUM(qty) FROM gl WHERE code = '1200' AND tank_id = t.id), 0),
         d.product_litres,
         COALESCE((SELECT SUM(qty) FROM gl WHERE code = '1200' AND tank_id = t.id), 0) - d.product_litres, 'L'
    FROM tank t
    CROSS JOIN LATERAL (SELECT dr.product_litres FROM dip_reading dr, cut
                         WHERE dr.tank_id = t.id AND dr.context = 'SHIFT_CLOSE' AND dr.captured_at < cut.t
                         ORDER BY dr.captured_at DESC LIMIT 1) d
  UNION ALL
  -- 5. Shop stock: items in the ledger against items on hand.
  SELECT 'Shop stock (1210)', s.code || ': items against stock on hand',
         COALESCE((SELECT SUM(qty) FROM gl WHERE code = '1210' AND site_id = s.id), 0),
         COALESCE((SELECT SUM(dm.signed_qty) FROM dry_movement dm, cut WHERE dm.site_id = s.id AND dm.occurred_at < cut.t), 0),
         COALESCE((SELECT SUM(qty) FROM gl WHERE code = '1210' AND site_id = s.id), 0)
       - COALESCE((SELECT SUM(dm.signed_qty) FROM dry_movement dm, cut WHERE dm.site_id = s.id AND dm.occurred_at < cut.t), 0),
         'items'
    FROM site s WHERE EXISTS (SELECT 1 FROM dry_movement dm WHERE dm.site_id = s.id)
  UNION ALL
  -- 6. Cash on hand: the ledger against cash taken, less banked and paid out.
  SELECT 'Cash on hand (1000)', s.code || ': cash taken less banked and paid out',
         COALESCE((SELECT SUM(amount) FROM gl WHERE code = '1000' AND site_id = s.id), 0),
         COALESCE((SELECT -SUM(mm.amount) FROM money_movement mm, cut
                    WHERE mm.site_id = s.id AND mm.settlement = 'CASH' AND mm.recorded_at < cut.t), 0)
       - COALESCE((SELECT SUM(b.amount) FROM banking b, cut WHERE b.site_id = s.id AND b.banked_at < cut.t), 0)
       - COALESCE((SELECT SUM(e.amount) FROM expense e, cut WHERE e.site_id = s.id AND e.paid_from = 'TILL_CASH'
                      AND e.recorded_at < cut.t), 0),
         NULL::numeric, fn_tenant_currency()
    FROM site s
  UNION ALL
  -- 7. Transfers between sites: nothing should be left in transit.
  SELECT 'Transfers in transit (2200)', 'should be nil across the company',
         COALESCE((SELECT SUM(amount) FROM gl WHERE code = '2200'), 0), 0::numeric,
         COALESCE((SELECT SUM(amount) FROM gl WHERE code = '2200'), 0), fn_tenant_currency()
  UNION ALL
  -- 8. Payables: the control account against invoices less payments, by supplier.
  SELECT 'Payables (2000)', su.name || ': invoices less payments',
         COALESCE((SELECT -SUM(amount) FROM gl WHERE code = '2000' AND supplier_id = su.id), 0),
         COALESCE((SELECT SUM(i.amount) FROM supplier_invoice i, cut WHERE i.supplier_id = su.id AND i.recorded_at < cut.t), 0)
       - COALESCE((SELECT SUM(p.amount) FROM supplier_payment p, cut WHERE p.supplier_id = su.id AND p.recorded_at < cut.t), 0)
       + COALESCE((SELECT SUM(e.amount) FROM expense e, cut WHERE e.supplier_id = su.id AND e.paid_from = 'CREDIT'
                      AND e.recorded_at < cut.t), 0),
         NULL::numeric, fn_tenant_currency()
    FROM supplier su
   WHERE EXISTS (SELECT 1 FROM supplier_invoice i WHERE i.supplier_id = su.id)
      OR EXISTS (SELECT 1 FROM expense e WHERE e.supplier_id = su.id AND e.paid_from = 'CREDIT')
  UNION ALL
  -- 9. Received, not invoiced, by supplier: what was delivered (as loaded, at
  -- cost) against what their invoices have claimed.
  SELECT 'Received, not invoiced (2010)', su.name || ': delivered against invoiced',
         COALESCE((SELECT -SUM(amount) FROM gl WHERE code = '2010' AND supplier_id = su.id), 0),
         -- (810) at the supplier's price on the line: on a gain the movement
         -- carries the paid value spread over more litres.
         COALESCE((SELECT SUM(round(COALESCE(dl.loaded_litres, fm.litres) * COALESCE(dl.unit_cost, fm.unit_cost), 2))
                     FROM fuel_movement fm JOIN delivery_line dl ON dl.id = fm.delivery_line_id
                     JOIN delivery d ON d.id = dl.delivery_id, cut
                    WHERE fm.kind = 'DELIVERY_IN' AND d.supplier_id = su.id AND fm.occurred_at < cut.t), 0)
       - COALESCE((SELECT SUM(i.amount) FROM supplier_invoice i, cut WHERE i.supplier_id = su.id AND i.recorded_at < cut.t), 0),
         NULL::numeric, fn_tenant_currency()
    FROM supplier su
   WHERE EXISTS (SELECT 1 FROM delivery d WHERE d.supplier_id = su.id)
  UNION ALL
  -- 10. Shop purchases received with no supplier named, waiting for an invoice.
  SELECT 'Received, not invoiced (2010)', 'shop purchases, no supplier named',
         COALESCE((SELECT -SUM(amount) FROM gl WHERE code = '2010' AND supplier_id IS NULL), 0), NULL::numeric,
         NULL::numeric, fn_tenant_currency()
$$;

-- ---------------------------------------------------------------------------
-- The truck statement: every received delivery line, by truck and transporter.
-- Gain and loss are each zero or positive; a line has one or neither.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW v_truck_statement AS
SELECT dl.id                                   AS delivery_line_id,
       d.id                                    AS delivery_id,
       d.tenant_id, d.site_id,
       si.name                                 AS site_name,
       si.kind::text                           AS site_kind,
       -- The station's business date, as the books count a day: a truck offloaded at
       -- 01:00 belongs to the business day that started the morning before.
       fn_business_date(d.site_id, COALESCE(d.decant_ended_at, d.arrived_at)) AS delivered_on,
       COALESCE(NULLIF(upper(regexp_replace(d.truck_reg, '\s+', '', 'g')), ''), 'NO PLATE') AS truck_reg,
       COALESCE(NULLIF(d.transporter, ''), 'Not named') AS transporter,
       d.driver_name, d.delivery_note_no, su.name AS supplier_name,
       p.code                                  AS product_code,
       t.code                                  AS tank_code,
       dl.loaded_litres                        AS at20_litres,
       b.product_litres                        AS dip_before_litres,
       a.product_litres                        AS dip_after_litres,
       dl.sold_during_decant                   AS sold_during_litres,
       dl.received_litres - dl.rejected_litres AS received_litres,
       GREATEST(dl.received_litres - dl.rejected_litres - dl.loaded_litres, 0) AS gain_litres,
       GREATEST(dl.loaded_litres - (dl.received_litres - dl.rejected_litres), 0) AS loss_litres,
       dl.unit_cost,
       round(GREATEST(dl.loaded_litres - (dl.received_litres - dl.rejected_litres), 0)
             * COALESCE(dl.unit_cost, 0), 2)   AS loss_value
  FROM delivery_line dl
  JOIN delivery d ON d.id = dl.delivery_id AND d.status = 'RECEIVED'
  JOIN site si ON si.id = d.site_id
  JOIN tank t ON t.id = dl.tank_id
  JOIN product p ON p.id = dl.product_id
  LEFT JOIN supplier su ON su.id = d.supplier_id
  LEFT JOIN dip_reading b ON b.id = dl.dip_before_id
  LEFT JOIN dip_reading a ON a.id = dl.dip_after_id;
