-- =============================================================================
-- tools/replay/kiboga_depot_seed.sql -- Kiboga depot as its monthly workbook
-- shows it, for tools/replay/run_depot.sh.
--
-- The workbook gives no tank sizes, dead stock, costs or credit limits. Each
-- is set here so it cannot be the reason a day fails, and the report lists
-- them as assumptions:
--   * tanks a little above the highest stock the month reached, dead stock 0;
--   * costs are placeholders: litres and invoice values reconcile, margins don't;
--   * customers' credit limits high: the workbook records no payments;
--   * the depot is held to the company's limits as FCMS ships them
--     (0.5% and 50 L, no separate depot limits set);
--   * a station site with room to receive what the meters show left the depot
--     with no invoice -- see replay_depot.py.
-- Customers are created by the replay, from the dispatch register's names.
-- =============================================================================
BEGIN;
INSERT INTO tenant (id, name, country_code, base_currency, default_tz)
VALUES ('b0000000-0000-4000-8000-000000000001', 'Astro Investments (Kiboga depot replay)', 'UG', 'UGX', 'Africa/Kampala');
INSERT INTO tenant_policy (tenant_id, shift_variance_pct, shift_variance_litres, cash_variance_alert, attendant_cash_cap,
                           max_shortage_carry)
VALUES ('b0000000-0000-4000-8000-000000000001', 0.50, 50.00, 20000, 0, 100000000);
SELECT set_config('app.tenant_id', 'b0000000-0000-4000-8000-000000000001', TRUE);

INSERT INTO site (id, tenant_id, code, name, ownership, timezone, day_starts_at, kind) VALUES
  ('b1000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001',
   'KDP', 'Kiboga Depot', 'COCO', 'Africa/Kampala', '06:00', 'DEPOT'),
  ('b1000000-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-000000000001',
   'KIB', 'Kiboga Station', 'COCO', 'Africa/Kampala', '06:00', 'STATION');

INSERT INTO product (id, tenant_id, code, name) VALUES
  ('b2000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001', 'PMS', 'Petrol'),
  ('b2000000-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-000000000001', 'AGO', 'Diesel'),
  ('b2000000-0000-4000-8000-000000000003', 'b0000000-0000-4000-8000-000000000001', 'BIK', 'Kerosene');

INSERT INTO tank (id, tenant_id, site_id, product_id, code, nominal_litres, safe_fill, dead_stock, max_dip_mm)
SELECT v.id::uuid, 'b0000000-0000-4000-8000-000000000001', v.site::uuid, v.product::uuid, v.code, v.nominal, v.safe, 0, 4000
  FROM (VALUES
    ('b3000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'b2000000-0000-4000-8000-000000000001', 'D1-PMS',  70000,  68000),
    ('b3000000-0000-4000-8000-000000000002', 'b1000000-0000-4000-8000-000000000001', 'b2000000-0000-4000-8000-000000000002', 'D2-AGO',  50000,  48000),
    ('b3000000-0000-4000-8000-000000000003', 'b1000000-0000-4000-8000-000000000001', 'b2000000-0000-4000-8000-000000000003', 'D3-BIK',  35000,  34000),
    ('b3000000-0000-4000-8000-000000000011', 'b1000000-0000-4000-8000-000000000002', 'b2000000-0000-4000-8000-000000000001', 'S1-PMS', 200000, 195000),
    ('b3000000-0000-4000-8000-000000000012', 'b1000000-0000-4000-8000-000000000002', 'b2000000-0000-4000-8000-000000000002', 'S2-AGO', 200000, 195000))
  AS v(id, site, product, code, nominal, safe);
-- The sheets dip in LITRES; a linear chart only so millimetres are possible.
INSERT INTO tank_calibration (tenant_id, tank_id, dip_mm, litres)
SELECT 'b0000000-0000-4000-8000-000000000001', t.id, g * 50, g * t.nominal_litres / 80
  FROM tank t, generate_series(0, 80) g;

INSERT INTO staff (id, tenant_id, site_id, employee_no, full_name, role) VALUES
  ('b6000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'DMGR', 'Depot manager', 'MANAGER'),
  ('b6000000-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'DSUP', 'Depot supervisor', 'SUPERVISOR');

INSERT INTO supplier (id, tenant_id, code, name) VALUES
  ('b7000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001', 'ASTRO', 'Astro Investment (supplier on the delivery sheet)');
COMMIT;
