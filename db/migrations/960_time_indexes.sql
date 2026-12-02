-- =============================================================================
-- FCMS v2 -- 960_time_indexes.sql
--
-- The lists filter by business date, which an index cannot serve: the day a
-- row belongs to depends on its site's clock. Each filter now first narrows by
-- the raw time -- a business date is never more than a few days from it -- and
-- an index serves that; the exact day is then tested on what is left. The
-- per-site indexes already served one station; these serve the company-wide
-- lists, which span every site.
-- =============================================================================

CREATE INDEX IF NOT EXISTS credit_sale_time      ON credit_sale (recorded_at);
CREATE INDEX IF NOT EXISTS bulk_sale_time        ON bulk_sale (loaded_at);
CREATE INDEX IF NOT EXISTS credit_payment_time   ON credit_payment (received_at);
CREATE INDEX IF NOT EXISTS exception_flag_time   ON exception_flag (raised_at);
CREATE INDEX IF NOT EXISTS shortage_recovery_time ON shortage_recovery (recovered_at);
CREATE INDEX IF NOT EXISTS dip_reading_time      ON dip_reading (captured_at);
CREATE INDEX IF NOT EXISTS delivery_done_time    ON delivery ((COALESCE(decant_ended_at, arrived_at)));
