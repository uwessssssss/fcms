-- =============================================================================
-- FCMS v2 -- 840_transporters.sql
--
-- A transporter owes every litre its trucks deliver short (810). It was a
-- name typed on each delivery, so "Lakeside Haulage" and "Lakeside Haulge"
-- were two debtors. Transporters are now a list the company keeps; a
-- delivery chooses one. The typed name stays as it was written, for history.
-- =============================================================================

CREATE TABLE IF NOT EXISTS transporter (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenant(id),
  name       text NOT NULL CHECK (length(btrim(name)) >= 2),
  phone      text,
  is_active  boolean NOT NULL DEFAULT TRUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- One name per company, however it is capitalised or spaced.
CREATE UNIQUE INDEX IF NOT EXISTS transporter_one_name
  ON transporter (tenant_id, lower(regexp_replace(btrim(name), '\s+', ' ', 'g')));
SELECT fn_apply_tenant_rls('public', 'transporter');
GRANT SELECT, INSERT, UPDATE ON transporter TO fcms_app;
GRANT SELECT ON transporter TO fcms_ledger, fcms_readonly;

ALTER TABLE delivery ADD COLUMN IF NOT EXISTS transporter_id uuid REFERENCES transporter(id);

-- The names already typed become the list (one each), and their deliveries point to them.
INSERT INTO transporter (tenant_id, name)
SELECT DISTINCT ON (d.tenant_id, lower(regexp_replace(btrim(d.transporter), '\s+', ' ', 'g')))
       d.tenant_id, regexp_replace(btrim(d.transporter), '\s+', ' ', 'g')
  FROM delivery d
 WHERE length(btrim(COALESCE(d.transporter, ''))) >= 2
ON CONFLICT DO NOTHING;
UPDATE delivery d SET transporter_id = t.id
  FROM transporter t
 WHERE d.transporter_id IS NULL AND t.tenant_id = d.tenant_id
   AND lower(regexp_replace(btrim(t.name), '\s+', ' ', 'g'))
     = lower(regexp_replace(btrim(COALESCE(d.transporter, '')), '\s+', ' ', 'g'));

-- The statement names the transporter from the list; the typed name only where
-- a delivery chose none.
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
       d.transporter_id                        -- (840)
  FROM delivery_line dl
  JOIN delivery d ON d.id = dl.delivery_id AND d.status = 'RECEIVED'
  JOIN site si ON si.id = d.site_id
  JOIN tank t ON t.id = dl.tank_id
  JOIN product p ON p.id = dl.product_id
  LEFT JOIN transporter tr ON tr.id = d.transporter_id
  LEFT JOIN supplier su ON su.id = d.supplier_id
  LEFT JOIN dip_reading b ON b.id = dl.dip_before_id
  LEFT JOIN dip_reading a ON a.id = dl.dip_after_id;
