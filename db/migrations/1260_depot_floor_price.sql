-- =============================================================================
-- FCMS v2 -- 1260_depot_floor_price.sql   (Jawan, 22 Dec 2026)
--
-- Depot prices move with the market and differ by customer, so each load
-- carries its own price. Head office sets a FLOOR per product (company-wide,
-- or for one depot); a load below it needs a written explanation and head
-- office's approval BEFORE it is recorded: the depot asks (price_request),
-- head office approves or refuses, and only an approved request lets that
-- customer's load go out at that price, once. Every floor is kept with its
-- date, so a price is always judged by the floor of its day.
-- =============================================================================

CREATE TABLE IF NOT EXISTS product_floor_price (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenant(id),
  product_id     uuid NOT NULL REFERENCES product(id),
  site_id        uuid REFERENCES site(id),            -- NULL: every depot
  unit_price     numeric(12,4) NOT NULL CHECK (unit_price > 0),
  effective_from timestamptz NOT NULL DEFAULT now(),
  set_by         uuid NOT NULL REFERENCES staff(id),
  set_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS product_floor_price_lookup ON product_floor_price (tenant_id, product_id, effective_from DESC);
COMMENT ON TABLE product_floor_price IS 'Head office''s lowest depot price per product, from a time (1260). A depot''s own row wins over the company''s.';

CREATE TABLE IF NOT EXISTS price_request (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenant(id),
  site_id        uuid NOT NULL REFERENCES site(id),
  customer_id    uuid NOT NULL REFERENCES credit_customer(id),
  product_id     uuid NOT NULL REFERENCES product(id),
  unit_price     numeric(12,4) NOT NULL CHECK (unit_price > 0),
  floor_price    numeric(12,4) NOT NULL,
  litres         numeric(12,3) NOT NULL CHECK (litres > 0),
  reason         text NOT NULL CHECK (length(btrim(reason)) >= 10),
  requested_by   uuid NOT NULL REFERENCES staff(id),
  requested_at   timestamptz NOT NULL DEFAULT now(),
  status         text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REFUSED', 'USED')),
  decided_by     uuid REFERENCES staff(id),
  decided_at     timestamptz,
  decision_note  text,
  bulk_sale_id   uuid REFERENCES bulk_sale(id) DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT price_request_decider_not_requester CHECK (decided_by IS NULL OR decided_by <> requested_by)
);
COMMENT ON TABLE price_request IS 'A depot load below the floor price, waiting for head office (1260). Approved, it lets one load go out at that price.';

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['product_floor_price', 'price_request'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant_isolation', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant())', t || '_tenant_isolation', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO fcms_app', t);
    EXECUTE format('GRANT SELECT ON %I TO fcms_readonly, fcms_ledger', t);
  END LOOP;
END $$;

-- The floor in force for a product at a depot at a moment: the depot's own, else the company's.
CREATE OR REPLACE FUNCTION fn_floor_price(p_product uuid, p_site uuid, p_at timestamptz DEFAULT now())
RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT unit_price FROM product_floor_price
   WHERE product_id = p_product AND (site_id = p_site OR site_id IS NULL) AND effective_from <= p_at
   ORDER BY (site_id IS NOT NULL) DESC, effective_from DESC, set_at DESC LIMIT 1
$$;

CREATE OR REPLACE FUNCTION fn_set_floor_price(p_product uuid, p_site uuid, p_price numeric, p_actor uuid)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_id uuid;
BEGIN
  IF NOT fn_is_head_office(p_actor) THEN
    RAISE EXCEPTION 'HEAD_OFFICE_APPROVES: floor prices are set by head office.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO product_floor_price (tenant_id, product_id, site_id, unit_price, set_by)
  SELECT p.tenant_id, p.id, p_site, p_price, p_actor FROM product p WHERE p.id = p_product
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN RAISE EXCEPTION 'UNKNOWN_PRODUCT: %', p_product USING ERRCODE = 'no_data_found'; END IF;
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION fn_request_price(p_site uuid, p_customer uuid, p_product uuid, p_price numeric,
                                            p_litres numeric, p_reason text, p_actor uuid)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_floor numeric := fn_floor_price(p_product, p_site); v_id uuid;
BEGIN
  IF v_floor IS NULL OR p_price >= v_floor THEN
    RAISE EXCEPTION 'NOT_BELOW_FLOOR: % is not below the floor (%); record the load as it is.', p_price, COALESCE(v_floor::text, 'none set')
      USING ERRCODE = 'check_violation';
  END IF;
  IF NULLIF(btrim(p_reason), '') IS NULL OR length(btrim(p_reason)) < 10 THEN
    RAISE EXCEPTION 'BELOW_FLOOR_NEEDS_REASON: say why this customer pays % against a floor of %.', p_price, v_floor
      USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO price_request (tenant_id, site_id, customer_id, product_id, unit_price, floor_price, litres, reason, requested_by)
  SELECT s.tenant_id, p_site, p_customer, p_product, p_price, v_floor, p_litres, btrim(p_reason), p_actor FROM site s WHERE s.id = p_site
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION fn_decide_price_request(p_request uuid, p_approve boolean, p_note text, p_actor uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_r price_request%ROWTYPE;
BEGIN
  IF NOT fn_is_head_office(p_actor) THEN
    RAISE EXCEPTION 'HEAD_OFFICE_APPROVES: a price below the floor is approved by head office.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO v_r FROM price_request WHERE id = p_request FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'UNKNOWN_REQUEST: %', p_request USING ERRCODE = 'no_data_found'; END IF;
  IF v_r.status <> 'PENDING' THEN
    RAISE EXCEPTION 'ALREADY_DECIDED: this request is %.', v_r.status USING ERRCODE = 'check_violation';
  END IF;
  IF v_r.requested_by = p_actor THEN
    RAISE EXCEPTION 'DECIDE_OWN_REQUEST: someone else at head office decides your own request.' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE price_request SET status = CASE WHEN p_approve THEN 'APPROVED' ELSE 'REFUSED' END,
         decided_by = p_actor, decided_at = now(), decision_note = NULLIF(btrim(p_note), '')
   WHERE id = p_request;
END $$;

-- A load below the floor goes out only on an approved request for that
-- customer, product and price, once. Checked in the database so no path skips it.
ALTER TABLE bulk_sale ADD COLUMN IF NOT EXISTS price_request_id uuid REFERENCES price_request(id);
CREATE OR REPLACE FUNCTION trg_bulk_sale_floor() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_floor numeric := fn_floor_price(NEW.product_id, NEW.site_id, COALESCE(NEW.loaded_at, now())); v_r price_request%ROWTYPE;
BEGIN
  IF v_floor IS NULL OR NEW.unit_price >= v_floor THEN RETURN NEW; END IF;
  IF NEW.price_request_id IS NULL THEN
    RAISE EXCEPTION 'BELOW_FLOOR_NEEDS_APPROVAL: % is below head office''s floor of % for this product. Ask head office: the load waits for their approval.',
      NEW.unit_price, v_floor USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO v_r FROM price_request WHERE id = NEW.price_request_id FOR UPDATE;
  IF v_r.status IS DISTINCT FROM 'APPROVED' OR v_r.customer_id <> NEW.customer_id OR v_r.product_id <> NEW.product_id
     OR v_r.site_id <> NEW.site_id OR v_r.unit_price <> NEW.unit_price THEN
    RAISE EXCEPTION 'PRICE_REQUEST_DOES_NOT_MATCH: the approval is for another customer, product, depot or price, or is not approved (%).',
      COALESCE(v_r.status, 'none') USING ERRCODE = 'check_violation';
  END IF;
  UPDATE price_request SET status = 'USED', bulk_sale_id = NEW.id WHERE id = v_r.id;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS bulk_sale_floor ON bulk_sale;
CREATE TRIGGER bulk_sale_floor BEFORE INSERT ON bulk_sale FOR EACH ROW EXECUTE FUNCTION trg_bulk_sale_floor();
