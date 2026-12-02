-- =============================================================================
-- FCMS v2 -- 970_daily_loss_for_a_range.sql
--
-- The daily stock-loss figures for a range of days, built for that range.
--
-- v_daily_stock_loss rebuilt the whole history -- book stock at every close of
-- every tank since the start, and each day's change against the day before --
-- on every read, then kept the days asked for. It grew slower every day the
-- system ran: under twenty people at once the loss screen took 2-3 seconds on
-- a 90-day demo. fn_daily_stock_loss(from, to) builds the closes in the range
-- and each tank's last close before it (so the first day is measured from its
-- true previous close), and the sales, loads and deliveries of those days.
-- Same columns, same figures (checked against the view for every day of the
-- demo). The view is now the function over all time, for the readers that
-- want all of it; the screens call the function with their dates.
--
-- And a depot load is counted on its business day, not its calendar date.
-- =============================================================================

CREATE OR REPLACE FUNCTION fn_daily_stock_loss(p_from date, p_to date)
RETURNS TABLE (site_id uuid, business_date date, product_id uuid, product_code text, tank_id uuid,
               tank_code text, sold_litres numeric, received_litres numeric, book_litres numeric,
               actual_litres numeric(12,3), loss_litres numeric, loss_pct numeric, loss_value numeric,
               variance_level_litres numeric)
LANGUAGE sql STABLE AS $$
 WITH in_range AS (
         SELECT DISTINCT ON (d.tank_id, s.business_date) s.site_id,
            s.business_date,
            d.tank_id,
            t_1.product_id,
            d.product_litres AS actual_litres,
            d.captured_at
           FROM dip_reading d
             JOIN shift s ON s.id = d.shift_id
             JOIN tank t_1 ON t_1.id = d.tank_id
          WHERE d.context = 'SHIFT_CLOSE'::dip_context
            AND s.business_date BETWEEN p_from AND p_to
          ORDER BY d.tank_id, s.business_date, d.captured_at DESC
        ), before AS (
         -- Each tank's last close before the range: the first day's loss is
         -- measured from it, as it was when the whole history was built.
         SELECT DISTINCT ON (d.tank_id) s.site_id,
            s.business_date,
            d.tank_id,
            t_1.product_id,
            d.product_litres AS actual_litres,
            d.captured_at
           FROM dip_reading d
             JOIN shift s ON s.id = d.shift_id
             JOIN tank t_1 ON t_1.id = d.tank_id
          WHERE d.context = 'SHIFT_CLOSE'::dip_context
            AND s.business_date < p_from
          ORDER BY d.tank_id, s.business_date DESC, d.captured_at DESC
        ), closes AS (
         SELECT * FROM in_range UNION ALL SELECT * FROM before
        ), book AS (
         SELECT c.tank_id,
            c.business_date,
            fn_book_stock(c.tank_id, c.captured_at) AS book_litres,
            COALESCE(fn_weighted_avg_cost(c.tank_id, c.captured_at), 0::numeric) AS unit_cost
           FROM closes c
        ), sold AS (
         SELECT s.site_id,
            s.business_date,
            me.tank_id,
            sum(md.litres) AS sold_litres
           FROM meter_event me
             JOIN metered_disposition md ON md.meter_event_id = me.id AND md.kind = 'SALE'::disposition_kind
             JOIN shift s ON s.id = me.shift_id
          WHERE s.business_date BETWEEN p_from AND p_to
          GROUP BY s.site_id, s.business_date, me.tank_id
        ), bulk AS (
         -- A depot load by its business day, as every other line here: by
         -- calendar date a load at 02:00 sat on the next day's loss line.
         SELECT bs.site_id,
            fn_business_date(bs.site_id, bs.loaded_at) AS business_date,
            bs.tank_id,
            sum(bs.litres) AS sold_litres
           FROM bulk_sale bs
          WHERE bs.loaded_at >= p_from - 3 AND bs.loaded_at < p_to + 4
            AND fn_business_date(bs.site_id, bs.loaded_at) BETWEEN p_from AND p_to
          GROUP BY bs.site_id, (fn_business_date(bs.site_id, bs.loaded_at)), bs.tank_id
        ), received AS (
         SELECT s.site_id,
            s.business_date,
            fm.tank_id,
            sum(fm.litres) AS received_litres
           FROM fuel_movement fm
             JOIN shift s ON s.id = fm.shift_id
          WHERE fm.kind = 'DELIVERY_IN'::movement_kind AND s.business_date BETWEEN p_from AND p_to
          GROUP BY s.site_id, s.business_date, fm.tank_id
        ), lev AS (
         SELECT c.site_id,
            c.business_date,
            c.tank_id,
            c.product_id,
            c.actual_litres,
            c.captured_at,
            b.book_litres,
            b.unit_cost,
            c.actual_litres - b.book_litres AS level,
            lag(c.actual_litres - b.book_litres) OVER w AS prev_level,
            lag(c.captured_at) OVER w AS prev_captured
           FROM closes c
             JOIN book b ON b.tank_id = c.tank_id AND b.business_date = c.business_date
          WINDOW w AS (PARTITION BY c.tank_id ORDER BY c.business_date)
        ), inc AS (
         SELECT l.site_id,
            l.business_date,
            l.tank_id,
            l.product_id,
            l.actual_litres,
            l.captured_at,
            l.book_litres,
            l.unit_cost,
            l.level,
            l.prev_level,
            l.prev_captured,
            l.level - COALESCE(l.prev_level, 0::numeric) + COALESCE(( SELECT sum(fm.signed_litres) AS sum
                   FROM fuel_movement fm
                  WHERE fm.tank_id = l.tank_id AND fm.kind = 'STOCK_TAKE_ADJUST'::movement_kind AND fm.occurred_at > COALESCE(l.prev_captured, '-infinity'::timestamp with time zone) AND fm.occurred_at <= l.captured_at), 0::numeric) AS change
           FROM lev l
        )
 SELECT i.site_id,
    i.business_date,
    p.id AS product_id,
    p.code AS product_code,
    i.tank_id,
    t.code AS tank_code,
    COALESCE(so.sold_litres, 0::numeric) + COALESCE(bk.sold_litres, 0::numeric) AS sold_litres,
    COALESCE(r.received_litres, 0::numeric) AS received_litres,
    i.book_litres,
    i.actual_litres,
    round(i.change, 3) AS loss_litres,
        CASE
            WHEN (COALESCE(so.sold_litres, 0::numeric) + COALESCE(bk.sold_litres, 0::numeric)) > 0::numeric THEN round(i.change / (COALESCE(so.sold_litres, 0::numeric) + COALESCE(bk.sold_litres, 0::numeric)) * 100::numeric, 4)
            ELSE NULL::numeric
        END AS loss_pct,
    COALESCE(gl.value, round(i.change * i.unit_cost, 2)) AS loss_value,
    round(i.level, 3) AS variance_level_litres
   FROM inc i
     JOIN tank t ON t.id = i.tank_id
     JOIN product p ON p.id = i.product_id
     LEFT JOIN sold so ON so.tank_id = i.tank_id AND so.business_date = i.business_date
     LEFT JOIN bulk bk ON bk.tank_id = i.tank_id AND bk.business_date = i.business_date
     LEFT JOIN received r ON r.tank_id = i.tank_id AND r.business_date = i.business_date
     LEFT JOIN LATERAL ( SELECT sum(l.amount) AS value
           FROM gl_line l
             JOIN gl_journal j ON j.id = l.journal_id
             JOIN gl_account a ON a.id = l.account_id
             JOIN shift s ON s.id::text = j.source_id
          WHERE j.source = 'shift'::text AND a.code = '1200'::text AND l.tank_id = i.tank_id AND s.business_date = i.business_date AND l.memo ~~ 'To the closing dip%'::text
         HAVING count(*) > 0) gl ON true
  WHERE i.business_date BETWEEN p_from AND p_to
$$;
COMMENT ON FUNCTION fn_daily_stock_loss(date, date) IS
  'Daily stock loss per tank for a range of business days (970); the same rows as v_daily_stock_loss for those days.';
GRANT EXECUTE ON FUNCTION fn_daily_stock_loss(date, date) TO fcms_app, fcms_readonly;

-- Same columns and types as before (a function's numeric(12,3) comes back as numeric).
CREATE OR REPLACE VIEW v_daily_stock_loss AS
  SELECT f.site_id, f.business_date, f.product_id, f.product_code, f.tank_id, f.tank_code,
         f.sold_litres, f.received_litres, f.book_litres, f.actual_litres::numeric(12,3) AS actual_litres,
         f.loss_litres, f.loss_pct, f.loss_value, f.variance_level_litres
    FROM fn_daily_stock_loss('-infinity'::date, 'infinity'::date) f;
