-- =============================================================================
-- FCMS v2 -- 1160_delivery_approval_and_gain_loss.sql
--
-- DELIVERY APPROVAL. delivery.approve was a right a manager could be given
-- that controlled nothing: a received truck was final the moment its dips
-- were in, short or not (audit of 16 Dec 2026, item 7). Now:
--
--   a received delivery waits for a manager's approval   approved_by/_at
--   the person who received it cannot approve it         received_by <> approved_by
--   a truck short or over beyond the company's transit   a written note (10+
--   tolerance (tenant_policy.transit_loss_pct)            characters) is needed
--
-- Approving moves no litres and no money. The stock is what the dips found
-- when the truck was received (810): fuel in the tank is sold from the next
-- minute, so holding it off the books would show a false loss on every shift
-- until a manager signed. What the manager signs is the truck's result -- the
-- gain or loss against its note at 20 C -- which the truck statement shows.
--
-- GAINS AND LOSSES BY DAY AND BY MONTH. The Losses screen showed each tank's
-- dip gain or loss per day; truck gains and losses were only on the truck
-- statement. fn_stock_gain_loss_by_day puts both on one line per tank and
-- business day, with a running total from the start of the range; the month's
-- total is the stock adjustment for the month. fn_stock_gain_loss_by_month
-- totals the same by grade and month.
-- =============================================================================

ALTER TABLE delivery
  ADD COLUMN IF NOT EXISTS approved_at   timestamptz,
  ADD COLUMN IF NOT EXISTS approval_note text;

ALTER TABLE delivery DROP CONSTRAINT IF EXISTS delivery_approver_not_receiver;
ALTER TABLE delivery ADD CONSTRAINT delivery_approver_not_receiver
  CHECK (approved_by IS NULL OR received_by IS NULL OR approved_by <> received_by);
ALTER TABLE delivery DROP CONSTRAINT IF EXISTS delivery_approved_when_received;
ALTER TABLE delivery ADD CONSTRAINT delivery_approved_when_received
  CHECK (approved_by IS NULL OR status = 'RECEIVED');

-- -----------------------------------------------------------------------------
-- Approve a received delivery. The API checks delivery.approve; the station
-- scope trigger on delivery keeps it to the delivery's own site or head office.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_approve_delivery(p_delivery uuid, p_actor uuid, p_note text)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_d delivery%ROWTYPE; v_pct numeric; v_worst numeric; v_note text := NULLIF(btrim(p_note), '');
BEGIN
  SELECT * INTO v_d FROM delivery WHERE id = p_delivery FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'UNKNOWN_DELIVERY: %', p_delivery USING ERRCODE = 'no_data_found';
  END IF;
  IF v_d.status <> 'RECEIVED' THEN
    RAISE EXCEPTION 'DELIVERY_NOT_RECEIVED: delivery % is %, not received. Dip it in first.',
      v_d.delivery_note_no, v_d.status USING ERRCODE = 'check_violation';
  END IF;
  IF v_d.approved_by IS NOT NULL THEN
    RAISE EXCEPTION 'ALREADY_APPROVED: delivery % was approved on %',
      v_d.delivery_note_no, v_d.approved_at USING ERRCODE = 'check_violation';
  END IF;
  IF v_d.received_by = p_actor THEN
    RAISE EXCEPTION 'APPROVE_OWN_RECEIPT: you received delivery %; another manager approves it.',
      v_d.delivery_note_no USING ERRCODE = 'check_violation';
  END IF;

  SELECT transit_loss_pct INTO v_pct FROM tenant_policy WHERE tenant_id = v_d.tenant_id;
  SELECT max(abs(received_litres - rejected_litres - loaded_litres) / NULLIF(loaded_litres, 0) * 100)
    INTO v_worst FROM delivery_line WHERE delivery_id = p_delivery;
  IF COALESCE(v_worst, 0) > COALESCE(v_pct, 0) AND (v_note IS NULL OR length(v_note) < 10) THEN
    RAISE EXCEPTION 'APPROVAL_NOTE_REQUIRED: delivery % is %%% off its note, beyond the %%% allowed. '
      'Say what was found -- "seal 3 broken, claim raised with transporter".',
      v_d.delivery_note_no, round(v_worst, 2), v_pct USING ERRCODE = 'check_violation';
  END IF;

  UPDATE delivery SET approved_by = p_actor, approved_at = now(), approval_note = v_note
   WHERE id = p_delivery;
  RETURN jsonb_build_object('delivery_id', p_delivery, 'approved_at', now(),
                            'worst_pct', round(COALESCE(v_worst, 0), 4));
END $$;

-- The truck statement, with who approved each truck. Columns added at the end.
CREATE OR REPLACE VIEW v_truck_statement AS
SELECT dl.id                                   AS delivery_line_id,
       d.id                                    AS delivery_id,
       d.tenant_id, d.site_id,
       si.name                                 AS site_name,
       si.kind::text                           AS site_kind,
       fn_business_date(d.site_id, COALESCE(d.decant_ended_at, d.arrived_at)) AS delivered_on,
       COALESCE(NULLIF(upper(regexp_replace(d.truck_reg, '\s+', '', 'g')), ''), 'NO PLATE') AS truck_reg,
       COALESCE(tr.name, NULLIF(d.transporter, ''), 'Not named') AS transporter,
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
             * COALESCE(dl.unit_cost, 0), 2)   AS loss_value,
       d.transporter_id,                       -- (840)
       dl.tank_id,                             -- (1160) and who approved the truck
       d.approved_at,
       ap.full_name                            AS approved_by_name,
       d.approval_note
  FROM delivery_line dl
  JOIN delivery d ON d.id = dl.delivery_id AND d.status = 'RECEIVED'
  JOIN site si ON si.id = d.site_id
  JOIN tank t ON t.id = dl.tank_id
  JOIN product p ON p.id = dl.product_id
  LEFT JOIN transporter tr ON tr.id = d.transporter_id
  LEFT JOIN supplier su ON su.id = d.supplier_id
  LEFT JOIN dip_reading b ON b.id = dl.dip_before_id
  LEFT JOIN dip_reading a ON a.id = dl.dip_after_id
  LEFT JOIN staff ap ON ap.id = d.approved_by;
ALTER VIEW v_truck_statement SET (security_invoker = on);   -- (1005) it reads as the reader

-- -----------------------------------------------------------------------------
-- One line per tank and business day: the dips' gain or loss (as on the Losses
-- screen; negative is fuel the dips did not find), the trucks' gain and loss
-- against their notes at 20 C, the day's total, and the running total from the
-- range's first day. Signs: a gain is positive, a loss negative, everywhere.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_stock_gain_loss_by_day(p_from date, p_to date)
RETURNS TABLE (site_id uuid, tank_id uuid, tank_code text, product_code text, business_date date,
               dip_litres numeric, dip_value numeric, truck_gain_litres numeric, truck_loss_litres numeric,
               truck_loss_value numeric, trucks int, day_litres numeric, cumulative_litres numeric)
LANGUAGE sql STABLE AS $$
  WITH dip AS (
    SELECT l.site_id, l.tank_id, l.tank_code, l.product_code, l.business_date,
           sum(l.loss_litres) AS litres, sum(l.loss_value) AS value
      FROM fn_daily_stock_loss(p_from, p_to) l
     GROUP BY 1, 2, 3, 4, 5
  ), truck AS (
    SELECT ts.site_id, ts.tank_id, ts.tank_code, ts.product_code, ts.delivered_on AS business_date,
           sum(ts.gain_litres) AS gain, sum(ts.loss_litres) AS loss, sum(ts.loss_value) AS loss_value,
           count(DISTINCT ts.delivery_id)::int AS trucks
      FROM v_truck_statement ts
     WHERE ts.delivered_on BETWEEN p_from AND p_to
     GROUP BY 1, 2, 3, 4, 5
  ), day AS (
    SELECT COALESCE(d.site_id, t.site_id) AS site_id, COALESCE(d.tank_id, t.tank_id) AS tank_id,
           COALESCE(d.tank_code, t.tank_code) AS tank_code, COALESCE(d.product_code, t.product_code) AS product_code,
           COALESCE(d.business_date, t.business_date) AS business_date,
           COALESCE(d.litres, 0) AS dip_litres, COALESCE(d.value, 0) AS dip_value,
           COALESCE(t.gain, 0) AS truck_gain_litres, COALESCE(t.loss, 0) AS truck_loss_litres,
           COALESCE(t.loss_value, 0) AS truck_loss_value, COALESCE(t.trucks, 0) AS trucks
      FROM dip d
      FULL JOIN truck t ON t.tank_id = d.tank_id AND t.business_date = d.business_date
  )
  SELECT site_id, tank_id, tank_code, product_code, business_date,
         dip_litres, dip_value, truck_gain_litres, truck_loss_litres, truck_loss_value, trucks,
         dip_litres + truck_gain_litres - truck_loss_litres AS day_litres,
         sum(dip_litres + truck_gain_litres - truck_loss_litres)
           OVER (PARTITION BY tank_id ORDER BY business_date) AS cumulative_litres
    FROM day
$$;

-- By grade and month: what each month's stock adjustment comes to.
CREATE OR REPLACE FUNCTION fn_stock_gain_loss_by_month(p_from date, p_to date)
RETURNS TABLE (site_id uuid, product_code text, month date, dip_litres numeric, dip_value numeric,
               truck_gain_litres numeric, truck_loss_litres numeric, truck_loss_value numeric,
               trucks int, month_litres numeric)
LANGUAGE sql STABLE AS $$
  SELECT site_id, product_code, date_trunc('month', business_date)::date AS month,
         sum(dip_litres), sum(dip_value), sum(truck_gain_litres), sum(truck_loss_litres),
         sum(truck_loss_value), sum(trucks)::int, sum(day_litres)
    FROM fn_stock_gain_loss_by_day(p_from, p_to)
   GROUP BY 1, 2, 3
$$;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fcms_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION fn_approve_delivery(uuid, uuid, text) TO fcms_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION fn_stock_gain_loss_by_day(date, date) TO fcms_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION fn_stock_gain_loss_by_month(date, date) TO fcms_app';
    EXECUTE 'GRANT SELECT ON v_truck_statement TO fcms_app';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fcms_readonly') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION fn_stock_gain_loss_by_day(date, date) TO fcms_readonly';
    EXECUTE 'GRANT EXECUTE ON FUNCTION fn_stock_gain_loss_by_month(date, date) TO fcms_readonly';
  END IF;
END $$;
