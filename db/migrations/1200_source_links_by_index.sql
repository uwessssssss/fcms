-- =============================================================================
-- FCMS v2 -- 1200_source_links_by_index.sql   (stress test of 21 Dec 2026)
--
-- fn_gl_source_link found each record by `id::text = p_source_id`. Casting the
-- key to text hides it from its index, so every link read the whole table:
-- the stock card for one tank's last 30 days took 0.35 s on 90 days of data
-- and 1.4 s on a year; the whole year, 17 s. The ledger, journals and losses
-- link every line the same way. The record is now found by its key in its own
-- type (uuid, or bigint for fuel and shop movements); a source id that is not
-- one finds nothing, as before. Same answers, by index.
-- =============================================================================

CREATE OR REPLACE FUNCTION fn_gl_source_link(p_source text, p_source_id text)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE p_source
    WHEN 'shift' THEN
      (SELECT '/shift-closure/reports?shift=' || s.id FROM shift s WHERE s.id = (CASE WHEN p_source_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN p_source_id::uuid END))
    WHEN 'fuel_movement' THEN
      (SELECT CASE
                WHEN fm.delivery_line_id IS NOT NULL THEN
                  (SELECT '/inventory/deliveries?delivery=' || dl.delivery_id || '&from='
                          || fn_business_date(d.site_id, COALESCE(d.decant_ended_at, d.arrived_at))
                     FROM delivery_line dl JOIN delivery d ON d.id = dl.delivery_id WHERE dl.id = fm.delivery_line_id)
                WHEN fm.bulk_sale_id IS NOT NULL THEN
                  (SELECT '/depot?load=' || b.id || '&from=' || fn_business_date(b.site_id, b.loaded_at) FROM bulk_sale b WHERE b.id = fm.bulk_sale_id)
                WHEN fm.shift_id IS NOT NULL THEN '/shift-closure/reports?shift=' || fm.shift_id
                WHEN fm.stock_transfer_id IS NOT NULL THEN '/depot'
                ELSE '/inventory/tanks?tank=' || fm.tank_id      -- an opening balance: its tank
              END
         FROM fuel_movement fm WHERE fm.id = (CASE WHEN p_source_id ~ '^[0-9]{1,18}$' THEN p_source_id::bigint END))
    WHEN 'bulk_sale' THEN
      (SELECT '/depot?load=' || b.id || '&from=' || fn_business_date(b.site_id, b.loaded_at) FROM bulk_sale b WHERE b.id = (CASE WHEN p_source_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN p_source_id::uuid END))
    WHEN 'credit_payment' THEN
      (SELECT '/credit-customers?customer=' || cp.customer_id || '&payment=' || cp.id FROM credit_payment cp WHERE cp.id = (CASE WHEN p_source_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN p_source_id::uuid END))
    WHEN 'expense' THEN
      (SELECT '/expenses?expense=' || e.id || '&from=' || e.business_date FROM expense e WHERE e.id = (CASE WHEN p_source_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN p_source_id::uuid END))
    WHEN 'supplier_invoice' THEN
      (SELECT '/suppliers?supplier=' || i.supplier_id FROM supplier_invoice i WHERE i.id = (CASE WHEN p_source_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN p_source_id::uuid END))
    WHEN 'supplier_payment' THEN
      (SELECT '/suppliers?supplier=' || p.supplier_id FROM supplier_payment p WHERE p.id = (CASE WHEN p_source_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN p_source_id::uuid END))
    WHEN 'other_income' THEN
      (SELECT CASE WHEN o.shift_id IS NOT NULL THEN '/shift-closure/reports?shift=' || o.shift_id ELSE '/other-income' END
         FROM other_income o WHERE o.id = (CASE WHEN p_source_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN p_source_id::uuid END))
    WHEN 'dry_movement' THEN
      (SELECT CASE WHEN m.shift_id IS NOT NULL THEN '/shift-closure/reports?shift=' || m.shift_id ELSE '/other-stocks' END
         FROM dry_movement m WHERE m.id = (CASE WHEN p_source_id ~ '^[0-9]{1,18}$' THEN p_source_id::bigint END))
    WHEN 'banking' THEN '/books?tab=recs'
    WHEN 'money_transfer' THEN '/books?tab=recs'
    WHEN 'bank_statement_line' THEN '/books?tab=recs'
  END
$$;
