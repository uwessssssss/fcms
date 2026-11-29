-- 780: a stock loss is worth what the books say it is worth.
--
-- The Losses screen valued each day's loss with fn_weighted_avg_cost at the
-- closing dip; the shift's journal values the same litres at the ledger's
-- average cost for the tank (fn_gl_tank_avg) when it posts. The litres agreed
-- on every tank-day; the values drifted by a few shillings a day, UGX 189 on a
-- day with 140 L gone, so the screen and the profit and loss never matched.
--
-- Now: once a shift is posted, the loss is the value its journal moved into or
-- out of the tank ('To the closing dip'); an unposted day keeps the estimate.
-- Same columns, same types: v_cumulative_stock_loss is untouched.
CREATE OR REPLACE VIEW v_daily_stock_loss AS
 WITH closes AS (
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
          ORDER BY d.tank_id, s.business_date, d.captured_at DESC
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
          GROUP BY s.site_id, s.business_date, me.tank_id
        ), bulk AS (
         SELECT bs.site_id,
            bs.loaded_at::date AS business_date,
            bs.tank_id,
            sum(bs.litres) AS sold_litres
           FROM bulk_sale bs
          GROUP BY bs.site_id, (bs.loaded_at::date), bs.tank_id
        ), received AS (
         SELECT s.site_id,
            s.business_date,
            fm.tank_id,
            sum(fm.litres) AS received_litres
           FROM fuel_movement fm
             JOIN shift s ON s.id = fm.shift_id
          WHERE fm.kind = 'DELIVERY_IN'::movement_kind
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
    -- What the books posted for this tank and day once its shift is posted,
    -- else the estimate at average cost.
    COALESCE(gl.value, round(i.change * i.unit_cost, 2)) AS loss_value,
    round(i.level, 3) AS variance_level_litres
   FROM inc i
     JOIN tank t ON t.id = i.tank_id
     JOIN product p ON p.id = i.product_id
     LEFT JOIN sold so ON so.tank_id = i.tank_id AND so.business_date = i.business_date
     LEFT JOIN bulk bk ON bk.tank_id = i.tank_id AND bk.business_date = i.business_date
     LEFT JOIN received r ON r.tank_id = i.tank_id AND r.business_date = i.business_date
     LEFT JOIN LATERAL (
       SELECT sum(l.amount) AS value
         FROM gl_line l
         JOIN gl_journal j ON j.id = l.journal_id
         JOIN gl_account a ON a.id = l.account_id
         JOIN shift s ON s.id::text = j.source_id
        WHERE j.source = 'shift' AND a.code = '1200' AND l.tank_id = i.tank_id
          AND s.business_date = i.business_date AND l.memo LIKE 'To the closing dip%'
       HAVING count(*) > 0) gl ON true;
