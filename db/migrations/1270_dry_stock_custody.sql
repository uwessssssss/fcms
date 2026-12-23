-- =============================================================================
-- FCMS v2 -- 1270_dry_stock_custody.sql   (Jawan, 22 Dec 2026)
--
-- Dry stock has a named keeper each shift: what sits on a nozzle's display is
-- that attendant's, the shop's is the shop person's. The supervisor gives it
-- out at the start (dry_custody), it is counted at the close, and whatever is
-- missing after that person's own sales is charged to them like a cash short:
-- a staff shortage at the selling price (Dr 1110 staff shortages, Cr 5120
-- shop stock losses), the stock leaving the shelf at cost as a count
-- adjustment. A shift with stock given out does not close until it is counted.
--
-- Write-offs (damaged, expired, own use) no longer post on the station's word:
-- the station asks (dry_writeoff) with a reason, and head office's accountant
-- approves before the stock leaves the books.
-- =============================================================================

CREATE TABLE IF NOT EXISTS dry_custody (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenant(id),
  site_id      uuid NOT NULL REFERENCES site(id),
  shift_id     uuid NOT NULL REFERENCES shift(id),
  holder_id    uuid NOT NULL REFERENCES staff(id),
  place        text NOT NULL CHECK (place IN ('NOZZLE_DISPLAY', 'SHOP')),
  nozzle_id    uuid REFERENCES nozzle(id),
  item_id      uuid NOT NULL REFERENCES dry_item(id),
  issued_qty   numeric(12,3) NOT NULL CHECK (issued_qty >= 0),
  issued_by    uuid NOT NULL REFERENCES staff(id),
  issued_at    timestamptz NOT NULL DEFAULT now(),
  sold_qty     numeric(12,3),
  counted_qty  numeric(12,3) CHECK (counted_qty IS NULL OR counted_qty >= 0),
  counted_by   uuid REFERENCES staff(id),
  counted_at   timestamptz,
  short_qty    numeric(12,3),
  charged      numeric(14,2),
  shortage_id  uuid REFERENCES staff_shortage(id),
  UNIQUE (shift_id, holder_id, item_id)
);
COMMENT ON TABLE dry_custody IS 'Dry stock given to a named person for one shift, counted at the close; a shortage is charged to them (1270).';

CREATE TABLE IF NOT EXISTS dry_writeoff (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  site_id       uuid NOT NULL REFERENCES site(id),
  item_id       uuid NOT NULL REFERENCES dry_item(id),
  kind          dry_movement_kind NOT NULL CHECK (kind IN ('DAMAGE_OUT', 'EXPIRY_OUT', 'OWN_USE_OUT')),
  qty           numeric(12,3) NOT NULL CHECK (qty > 0),
  reason        text NOT NULL CHECK (length(btrim(reason)) >= 5),
  requested_by  uuid NOT NULL REFERENCES staff(id),
  requested_at  timestamptz NOT NULL DEFAULT now(),
  status        text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REFUSED')),
  decided_by    uuid REFERENCES staff(id),
  decided_at    timestamptz,
  decision_note text,
  movement_id   bigint,
  CONSTRAINT dry_writeoff_not_own CHECK (decided_by IS NULL OR decided_by <> requested_by)
);
COMMENT ON TABLE dry_writeoff IS 'A shop stock write-off waiting for head office''s accountant (1270).';
-- A shop stock shortage is charged with no cash-up behind it.
ALTER TABLE staff_shortage ALTER COLUMN cash_up_id DROP NOT NULL;
ALTER TABLE dry_movement ADD COLUMN IF NOT EXISTS writeoff_id uuid REFERENCES dry_writeoff(id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['dry_custody', 'dry_writeoff'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant_isolation', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant())', t || '_tenant_isolation', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO fcms_app', t);
    EXECUTE format('GRANT SELECT ON %I TO fcms_readonly, fcms_ledger', t);
  END LOOP;
END $$;

-- Head office's accountant (or the head office role itself, or an administrator).
CREATE OR REPLACE FUNCTION fn_is_head_office_accountant(p_staff uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM staff st JOIN site s ON s.id = st.site_id
                  WHERE st.id = p_staff AND st.is_active
                    AND (st.role IN ('HEAD_OFFICE', 'SYSTEM_ADMIN')
                         OR (st.role = 'ACCOUNTANT' AND s.kind = 'HEAD_OFFICE')))
$$;

-- ---------------------------------------------------------------- custody ---
CREATE OR REPLACE FUNCTION fn_issue_dry(p_shift uuid, p_holder uuid, p_place text, p_nozzle uuid,
                                        p_item uuid, p_qty numeric, p_actor uuid)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_s shift%ROWTYPE; v_id uuid;
BEGIN
  SELECT * INTO v_s FROM shift WHERE id = p_shift;
  IF NOT FOUND OR v_s.state <> 'OPEN' THEN
    RAISE EXCEPTION 'SHIFT_NOT_OPEN: dry stock is given out on an open shift.' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM staff WHERE id = p_holder AND is_active) THEN
    RAISE EXCEPTION 'UNKNOWN_STAFF: %', p_holder USING ERRCODE = 'no_data_found';
  END IF;
  IF p_place = 'NOZZLE_DISPLAY' AND p_nozzle IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM nozzle_assignment na WHERE na.shift_id = p_shift AND na.nozzle_id = p_nozzle AND na.attendant_id = p_holder) THEN
    RAISE EXCEPTION 'NOT_THIS_NOZZLES_ATTENDANT: the display at a nozzle is given to the attendant on that nozzle.' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO dry_custody (tenant_id, site_id, shift_id, holder_id, place, nozzle_id, item_id, issued_qty, issued_by)
  VALUES (v_s.tenant_id, v_s.site_id, p_shift, p_holder, p_place, p_nozzle, p_item, p_qty, p_actor)
  ON CONFLICT (shift_id, holder_id, item_id) DO UPDATE SET issued_qty = dry_custody.issued_qty + EXCLUDED.issued_qty
  WHERE dry_custody.counted_at IS NULL
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN RAISE EXCEPTION 'ALREADY_COUNTED: this person''s stock was counted already.' USING ERRCODE = 'check_violation'; END IF;
  RETURN v_id;
END $$;

-- What that person sold of that item in that shift.
CREATE OR REPLACE FUNCTION fn_dry_sold_by(p_shift uuid, p_holder uuid, p_item uuid)
RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT COALESCE(SUM(l.qty), 0) FROM dry_sale_line l JOIN dry_sale s ON s.id = l.sale_id
   WHERE s.shift_id = p_shift AND s.seller_id = p_holder AND l.item_id = p_item
$$;

CREATE OR REPLACE FUNCTION fn_count_dry_custody(p_custody uuid, p_counted numeric, p_actor uuid)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE c dry_custody%ROWTYPE; v_sold numeric; v_short numeric; v_price numeric; v_amt numeric;
        v_ss uuid; v_name text; v_cur char(3);
BEGIN
  SELECT * INTO c FROM dry_custody WHERE id = p_custody FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'UNKNOWN_CUSTODY: %', p_custody USING ERRCODE = 'no_data_found'; END IF;
  IF c.counted_at IS NOT NULL THEN RAISE EXCEPTION 'ALREADY_COUNTED: counted at %.', c.counted_at USING ERRCODE = 'check_violation'; END IF;
  IF p_counted IS NULL OR p_counted < 0 THEN RAISE EXCEPTION 'INVALID_COUNT: count what is there, 0 or more.' USING ERRCODE = 'check_violation'; END IF;
  IF p_actor = c.holder_id THEN
    RAISE EXCEPTION 'COUNT_OWN_STOCK: someone else counts what you were given.' USING ERRCODE = 'check_violation';
  END IF;
  v_sold := fn_dry_sold_by(c.shift_id, c.holder_id, c.item_id);
  v_short := c.issued_qty - v_sold - p_counted;     -- > 0 missing, < 0 more than expected
  SELECT full_name INTO v_name FROM staff WHERE id = c.holder_id;

  IF v_short <> 0 THEN
    INSERT INTO dry_movement (tenant_id, site_id, item_id, shift_id, kind, qty, signed_qty, note, occurred_at, recorded_by)
    VALUES (c.tenant_id, c.site_id, c.item_id, c.shift_id, 'COUNT_ADJUST', abs(v_short), -v_short,
            CASE WHEN v_short > 0 THEN 'Short at the close, charged to ' ELSE 'Over at the close, kept by ' END || COALESCE(v_name, 'staff'),
            now(), p_actor);
  END IF;

  IF v_short > 0 THEN
    v_price := fn_dry_price(c.site_id, c.item_id, now());
    v_amt := round(v_short * COALESCE(v_price, 0), 2);
    IF v_amt > 0 THEN
      SELECT t.base_currency INTO v_cur FROM tenant t WHERE t.id = c.tenant_id;
      INSERT INTO staff_shortage (tenant_id, site_id, staff_id, shift_id, amount, currency, reason)
      VALUES (c.tenant_id, c.site_id, c.holder_id, c.shift_id, v_amt, COALESCE(v_cur, 'UGX'),
              'Shop stock short at the close: ' || v_short::text || ' of ' || (SELECT name FROM dry_item WHERE id = c.item_id))
      RETURNING id INTO v_ss;
      -- posted after the row carries what was charged (below)
    END IF;
  END IF;

  UPDATE dry_custody SET sold_qty = v_sold, counted_qty = p_counted, counted_by = p_actor, counted_at = now(),
         short_qty = v_short, charged = v_amt, shortage_id = v_ss
   WHERE id = c.id;
  IF COALESCE(v_amt, 0) > 0 THEN PERFORM fn_gl_post_dry_custody(c.id); END IF;
  RETURN jsonb_build_object('sold', v_sold, 'counted', p_counted, 'short', v_short, 'charged', COALESCE(v_amt, 0));
END $$;

-- A shift with stock given out does not close until it is counted.
CREATE OR REPLACE FUNCTION trg_shift_dry_counted() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE n int;
BEGIN
  IF COALESCE(current_setting('fcms.close_preview', true), '') = 'on' THEN RETURN NEW; END IF;
  SELECT count(*) INTO n FROM dry_custody WHERE shift_id = NEW.id AND counted_at IS NULL;
  IF n > 0 THEN
    RAISE EXCEPTION 'DRY_STOCK_NOT_COUNTED: % lot(s) of shop stock given out this shift are not counted yet. Count them before closing.', n
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS shift_dry_counted ON shift;
CREATE TRIGGER shift_dry_counted BEFORE UPDATE OF state ON shift FOR EACH ROW
  WHEN (NEW.state = 'DECLARED' AND OLD.state IS DISTINCT FROM 'DECLARED') EXECUTE FUNCTION trg_shift_dry_counted();

-- ------------------------------------------------------------- write-offs ---
CREATE OR REPLACE FUNCTION fn_request_dry_writeoff(p_site uuid, p_item uuid, p_kind text, p_qty numeric, p_reason text, p_actor uuid)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_id uuid;
BEGIN
  IF NULLIF(btrim(p_reason), '') IS NULL OR length(btrim(p_reason)) < 5 THEN
    RAISE EXCEPTION 'REASON_REQUIRED: say what happened to it.' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO dry_writeoff (tenant_id, site_id, item_id, kind, qty, reason, requested_by)
  SELECT s.tenant_id, p_site, p_item, p_kind::dry_movement_kind, p_qty, btrim(p_reason), p_actor FROM site s WHERE s.id = p_site
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION fn_decide_dry_writeoff(p_id uuid, p_approve boolean, p_note text, p_actor uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE w dry_writeoff%ROWTYPE; v_m bigint;
BEGIN
  IF NOT fn_is_head_office_accountant(p_actor) THEN
    RAISE EXCEPTION 'HEAD_OFFICE_ACCOUNTANT_APPROVES: a write-off is approved by head office''s accountant.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO w FROM dry_writeoff WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'UNKNOWN_WRITEOFF: %', p_id USING ERRCODE = 'no_data_found'; END IF;
  IF w.status <> 'PENDING' THEN RAISE EXCEPTION 'ALREADY_DECIDED: this write-off is %.', w.status USING ERRCODE = 'check_violation'; END IF;
  IF w.requested_by = p_actor THEN
    RAISE EXCEPTION 'DECIDE_OWN_REQUEST: someone else approves your own write-off.' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE dry_writeoff SET status = CASE WHEN p_approve THEN 'APPROVED' ELSE 'REFUSED' END,
         decided_by = p_actor, decided_at = now(), decision_note = NULLIF(btrim(p_note), '')
   WHERE id = p_id;
  IF p_approve THEN
    INSERT INTO dry_movement (tenant_id, site_id, item_id, kind, qty, signed_qty, note, occurred_at, recorded_by, writeoff_id)
    VALUES (w.tenant_id, w.site_id, w.item_id, w.kind, w.qty, w.qty * fn_dry_sign(w.kind), w.reason, now(), p_actor, w.id)
    RETURNING id INTO v_m;
    UPDATE dry_writeoff SET movement_id = v_m WHERE id = p_id;
  END IF;
END $$;

-- No write-off leaves the books without an approved request behind it.
CREATE OR REPLACE FUNCTION trg_dry_writeoff_approved() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.kind IN ('DAMAGE_OUT', 'EXPIRY_OUT', 'OWN_USE_OUT') AND NEW.note IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM dry_writeoff w WHERE w.id = NEW.writeoff_id AND w.status = 'APPROVED'
                        AND w.item_id = NEW.item_id AND w.qty = NEW.qty AND w.movement_id IS NULL) THEN
    RAISE EXCEPTION 'WRITEOFF_NEEDS_APPROVAL: a write-off is asked for and approved by head office''s accountant before it leaves the books.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS dry_writeoff_approved ON dry_movement;
CREATE TRIGGER dry_writeoff_approved BEFORE INSERT ON dry_movement FOR EACH ROW EXECUTE FUNCTION trg_dry_writeoff_approved();

-- The poster for a shop stock shortage charged to its keeper.
CREATE OR REPLACE FUNCTION fn_gl_post_dry_custody(p_id uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c dry_custody%ROWTYPE;
BEGIN
  SELECT * INTO c FROM dry_custody WHERE id = p_id;
  IF NOT FOUND OR COALESCE(c.charged, 0) <= 0 THEN RETURN NULL; END IF;
  RETURN fn_gl_post(c.tenant_id, c.site_id, 'dry_custody', c.id::text, c.counted_at,
    'Shop stock short, charged to ' || COALESCE((SELECT full_name FROM staff WHERE id = c.holder_id), 'staff'),
    jsonb_build_array(
      jsonb_build_object('code', '1110', 'amount', c.charged, 'staff_id', c.holder_id),
      jsonb_build_object('code', '5120', 'amount', -c.charged, 'site_id', c.site_id, 'memo', 'Recovered from staff at the selling price')),
    c.counted_by, NULL);
END $$;
ALTER FUNCTION fn_gl_post_dry_custody(uuid) OWNER TO fcms_ledger;
