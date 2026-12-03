-- =============================================================================
-- FCMS v2 -- 995_loss_value_once.sql
--
-- The loss screen ran ten times slower for the application than for the
-- database's owner: row security adds a company filter to every table, and
-- with it the planner reordered the per-row lookup of the books' value to
-- start from the ledger lines and check a shift for each one. The value is
-- now found once for the whole range and joined by tank and day, and the
-- shifts' ids are made text before the join (a cast inside it is not
-- leakproof, which under row security stopped the planner using it). Same rows.
-- Timed as fcms_app, as the API runs it -- the earlier timings were taken as
-- the owner, which row security does not filter.
-- =============================================================================

CREATE OR REPLACE FUNCTION fn_daily_stock_loss(p_from date, p_to date)
RETURNS TABLE (site_id uuid, business_date date, product_id uuid, product_code text, tank_id uuid,
               tank_code text, sold_litres numeric, received_litres numeric, book_litres numeric,
               actual_litres numeric(12,3), loss_litres numeric, loss_pct numeric, loss_value numeric,
               variance_level_litres numeric)
LANGUAGE sql STABLE AS $$
 WITH sh AS MATERIALIZED (
         -- The shifts of the range, their ids already text. Under row security a
         -- uuid-to-text cast inside the join is not leakproof, so the planner
         -- would not join on it and rescanned the shifts for every ledger line.
         SELECT s.id::text AS sid, s.business_date
           FROM shift s WHERE s.business_date BETWEEN p_from AND p_to
        ), gl AS (
         -- (995) The value in the books of each tank and day, once for the range: the
         -- shifts of those days, their journals, the stock lines of the tank. As a
         -- lookup per row it was reordered under row security to start from
         -- the ledger lines and check a shift for each -- 17,000 lookups for a
         -- month.
         SELECT l.tank_id, sh.business_date, sum(l.amount) AS value
           FROM sh
             JOIN gl_journal j ON j.source = 'shift'::text AND j.source_id = sh.sid
             JOIN gl_line l ON l.journal_id = j.id
             JOIN gl_account a ON a.id = l.account_id AND a.code = '1200'::text
          WHERE l.tank_id IS NOT NULL AND l.memo ~~ 'To the closing dip%'::text
          GROUP BY l.tank_id, sh.business_date
        ), in_range AS (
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
         -- The last close of each tank before the range: the first loss is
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
         -- calendar date a load at 02:00 sat on the loss line of the next day.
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
     -- (995) The value in the books of each tank and day, found once for the range.
     LEFT JOIN gl ON gl.tank_id = i.tank_id AND gl.business_date = i.business_date
  WHERE i.business_date BETWEEN p_from AND p_to
$$;

-- Stock-take adjustments are rare; the loss screen asks for them per tank per
-- day. Without their own index it read every movement of the tank up to the
-- dip and threw them all away.
CREATE INDEX IF NOT EXISTS fuel_movement_stock_take_idx
    ON fuel_movement (tank_id, occurred_at)
    WHERE kind = 'STOCK_TAKE_ADJUST'::movement_kind;

-- "Has this journal been reversed?" is asked of every shift's journal on the
-- shift log and in the books. With no index on the link it read every journal
-- of the company each time.
CREATE INDEX IF NOT EXISTS gl_journal_reverses_idx
    ON gl_journal (reverses_id) WHERE reverses_id IS NOT NULL;
