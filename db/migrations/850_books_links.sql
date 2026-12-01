-- =============================================================================
-- FCMS v2 -- 850_books_links.sql
--
-- Every journal comes from a record: a shift, a delivery, a payment. The books
-- screen showed the journal and stopped there. This names the screen that
-- shows the record behind a journal, so a ledger line opens its cause.
--
-- A record from an earlier month carries its date (&from=), so the screen opens
-- on a period that holds it: they open on this month.
--
-- Read as the signed-in user: a record another station's user cannot see
-- gives no link (row security), never someone else's page.
-- =============================================================================

CREATE OR REPLACE FUNCTION fn_gl_source_link(p_source text, p_source_id text)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE p_source
    WHEN 'shift' THEN
      (SELECT '/shift-closure/reports?shift=' || s.id FROM shift s WHERE s.id::text = p_source_id)
    WHEN 'fuel_movement' THEN
      (SELECT CASE
                WHEN fm.delivery_line_id IS NOT NULL THEN
                  (SELECT '/inventory/deliveries?delivery=' || dl.delivery_id || '&from='
                          || fn_business_date(d.site_id, COALESCE(d.decant_ended_at, d.arrived_at))
                     FROM delivery_line dl JOIN delivery d ON d.id = dl.delivery_id WHERE dl.id = fm.delivery_line_id)
                WHEN fm.bulk_sale_id IS NOT NULL THEN
                  (SELECT '/credit-customers?customer=' || b.customer_id FROM bulk_sale b WHERE b.id = fm.bulk_sale_id AND b.customer_id IS NOT NULL)
                WHEN fm.shift_id IS NOT NULL THEN '/shift-closure/reports?shift=' || fm.shift_id
                WHEN fm.stock_transfer_id IS NOT NULL THEN '/depot'
                ELSE '/inventory/tanks?tank=' || fm.tank_id      -- an opening balance: its tank
              END
         FROM fuel_movement fm WHERE fm.id::text = p_source_id)
    WHEN 'bulk_sale' THEN
      (SELECT '/credit-customers?customer=' || b.customer_id FROM bulk_sale b WHERE b.id::text = p_source_id AND b.customer_id IS NOT NULL)
    WHEN 'credit_payment' THEN
      (SELECT '/credit-customers?customer=' || cp.customer_id FROM credit_payment cp WHERE cp.id::text = p_source_id)
    WHEN 'expense' THEN
      (SELECT '/expenses?expense=' || e.id || '&from=' || e.business_date FROM expense e WHERE e.id::text = p_source_id)
    WHEN 'supplier_invoice' THEN
      (SELECT '/suppliers?supplier=' || i.supplier_id FROM supplier_invoice i WHERE i.id::text = p_source_id)
    WHEN 'supplier_payment' THEN
      (SELECT '/suppliers?supplier=' || p.supplier_id FROM supplier_payment p WHERE p.id::text = p_source_id)
    WHEN 'other_income' THEN
      (SELECT CASE WHEN o.shift_id IS NOT NULL THEN '/shift-closure/reports?shift=' || o.shift_id ELSE '/other-income' END
         FROM other_income o WHERE o.id::text = p_source_id)
    WHEN 'dry_movement' THEN
      (SELECT CASE WHEN m.shift_id IS NOT NULL THEN '/shift-closure/reports?shift=' || m.shift_id ELSE '/other-stocks' END
         FROM dry_movement m WHERE m.id::text = p_source_id)
    WHEN 'banking' THEN '/books?tab=recs'
    WHEN 'money_transfer' THEN '/books?tab=recs'
    WHEN 'bank_statement_line' THEN '/books?tab=recs'
  END
$$;
COMMENT ON FUNCTION fn_gl_source_link(text, text) IS
  'The screen that shows the record behind a journal: a ledger line opens its cause.';
GRANT EXECUTE ON FUNCTION fn_gl_source_link(text, text) TO fcms_app, fcms_readonly;
