-- =============================================================================
-- 1050  Each tank's reorder level, and one definition of how a tank stands.
--
--   1  A tank was "critical" at 15% of its size, fixed in two places (the
--      tank screen's query and the dashboard's script). 15% of a 20,000 L
--      station tank and of a 150,000 L depot tank are different emergencies.
--      Each tank now has its own reorder level in litres, set by head office
--      on Administration, 3,000 L until they set it.
--   2  How long the stock lasts counted forecourt nozzle sales only, so a
--      depot tank, which loads trucks and sends transfers, had no draw rate
--      and no time to empty: blank exactly where an order is placed. It now
--      counts everything that leaves a tank: nozzle sales, truck loads and
--      transfers out, over the days the site traded.
--   3  The tank screen, the dashboard and the alert list read a tank's state
--      from these functions, so they cannot disagree.
-- =============================================================================

ALTER TABLE tank ADD COLUMN IF NOT EXISTS reorder_litres numeric(12,2) NOT NULL DEFAULT 3000;
DO $$ BEGIN
  ALTER TABLE tank ADD CONSTRAINT tank_reorder_litres_check CHECK (reorder_litres >= 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
COMMENT ON COLUMN tank.reorder_litres IS
  'At or below this many litres the tank is critical: order now. Set per tank by head office.';

-- What is in the tank, as the tank screen shows it: the last dip, else the book.
CREATE OR REPLACE FUNCTION fn_tank_on_hand(p_tank uuid) RETURNS numeric
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    (SELECT d.product_litres FROM dip_reading d WHERE d.tank_id = p_tank ORDER BY d.captured_at DESC LIMIT 1),
    fn_book_stock(p_tank));
$$;

-- Litres a trading day leaves the tank, over the site's last 14 business days:
-- nozzle sales, truck loads and transfers out, divided by the days the site ran
-- a shift. NULL when the site has not traded in that time.
CREATE OR REPLACE FUNCTION fn_tank_draw_per_day(p_tank uuid) RETURNS numeric
LANGUAGE sql STABLE AS $$
  WITH t AS (
    SELECT tk.id, tk.site_id, fn_business_date(tk.site_id, now()) AS today FROM tank tk WHERE tk.id = p_tank
  ),
  days AS (
    SELECT count(DISTINCT sh.business_date) AS n
      FROM shift sh, t
     WHERE sh.site_id = t.site_id AND sh.business_date > t.today - 14 AND sh.business_date <= t.today
  ),
  out AS (
    SELECT COALESCE((SELECT SUM(md.litres)
                       FROM metered_disposition md
                       JOIN meter_event me ON me.id = md.meter_event_id
                       JOIN nozzle n       ON n.id = me.nozzle_id
                       JOIN shift sh       ON sh.id = me.shift_id, t
                      WHERE n.tank_id = t.id AND md.kind = 'SALE'
                        AND sh.business_date > t.today - 14 AND sh.business_date <= t.today), 0)
         + COALESCE((SELECT SUM(bs.litres) FROM bulk_sale bs, t
                      WHERE bs.tank_id = t.id
                        AND fn_record_date(t.site_id, bs.loaded_at, NULL) > t.today - 14), 0)
         + COALESCE((SELECT SUM(st.litres) FROM stock_transfer st, t
                      WHERE st.from_tank_id = t.id
                        AND fn_record_date(t.site_id, st.moved_at, NULL) > t.today - 14), 0) AS litres
  )
  SELECT CASE WHEN days.n > 0 THEN round(out.litres / days.n, 1) END FROM days, out;
$$;

-- normal | low | critical | replenishing. A tank that took a delivery today is
-- replenishing, however little is in it: colouring a delivery in progress as an
-- alarm is how an operator learns to ignore the colour. Critical: at or below
-- its reorder level. Low: at or below 30% of its size.
CREATE OR REPLACE FUNCTION fn_tank_status(p_tank uuid) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT CASE
           WHEN EXISTS (SELECT 1 FROM delivery_line dl JOIN delivery d ON d.id = dl.delivery_id
                         WHERE dl.tank_id = tk.id AND d.decant_ended_at IS NOT NULL
                           AND d.decant_ended_at::date = current_date) THEN 'replenishing'
           WHEN fn_tank_on_hand(tk.id) <= tk.reorder_litres THEN 'critical'
           WHEN fn_tank_on_hand(tk.id) / NULLIF(tk.nominal_litres, 0) <= 0.30 THEN 'low'
           ELSE 'normal'
         END
    FROM tank tk WHERE tk.id = p_tank;
$$;

GRANT EXECUTE ON FUNCTION fn_tank_on_hand(uuid), fn_tank_draw_per_day(uuid), fn_tank_status(uuid) TO fcms_app;
