-- =============================================================================
-- 1130  Duplicate indexes out; the last-reading index in
--       (audit of 16 Dec 2026, item 14).
--
-- Every write to these tables kept two copies of the same index. A two-column
-- btree read backwards serves the opposite order, so (a, b) and (a, b DESC)
-- are one index kept twice; fuel_movement had an exact copy, and a unique
-- index already serves every lookup a plain one on the same columns would.
-- The shift pair is the one not strictly identical (four columns, mixed
-- order): the unique index read backwards gives the day's shifts newest
-- first, and any re-sort is within one day's two or three shifts.
--
-- Kept (one of each pair) is the index a constraint owns, or the older name.
--
-- meter_reading: "the last reading on this nozzle" is asked on every
-- opening, close and meter check, ordered captured_at DESC, id DESC. With
-- only (nozzle_id) it read every reading the nozzle ever had and sorted
-- them; this index answers it from its first entry, and replaces (nozzle_id).
-- =============================================================================
DROP INDEX IF EXISTS bulk_sale_site_id_loaded_at_idx;            -- = bulk_sale_day
DROP INDEX IF EXISTS meter_event_assignment_idx;                 -- = meter_event_assignment_id_key (unique)
DROP INDEX IF EXISTS stock_transfer_from_site_id_moved_at_idx;   -- = stock_transfer_from_day
DROP INDEX IF EXISTS shift_site_id_business_date_label_segment_idx; -- ~ the unique key, read backwards
DROP INDEX IF EXISTS fuel_movement_stock_sum;                    -- exact copy of fuel_movement_book_stock_idx
DROP INDEX IF EXISTS credit_payment_customer_time;               -- = credit_payment_customer_id_received_at_idx
DROP INDEX IF EXISTS credit_sale_customer_time;                  -- = credit_sale_customer_id_recorded_at_idx
DROP INDEX IF EXISTS expense_site_id_business_date_idx;          -- = expense_site_day
DROP INDEX IF EXISTS atg_reading_tank_id_polled_at_idx;          -- = atg_reading_tank_id_polled_at_key (unique)
DROP INDEX IF EXISTS price_change_site_id_product_id_effective_from_idx; -- = one_executed_price_per_instant

CREATE INDEX IF NOT EXISTS meter_reading_nozzle_last
  ON meter_reading (nozzle_id, captured_at DESC, id DESC);
DROP INDEX IF EXISTS meter_reading_nozzle_idx;                   -- a prefix of meter_reading_nozzle_last
