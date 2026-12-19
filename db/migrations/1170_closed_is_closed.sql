-- =============================================================================
-- FCMS v2 -- 1170_closed_is_closed.sql   (full system test of 18 Dec 2026)
--
-- What the test of a full station day and a messy one found, held where every
-- way in has to pass: the database.
--
--   1  A TRUCK IS RECEIVED ONCE. The second receive of the same delivery booked
--      its stock and the supplier's bill a second time: the API marked it
--      DECANTING again before fn_receive_delivery looked for RECEIVED, so the
--      check never fired. A received delivery's status and its lines' figures
--      no longer change.
--   2  A CLOSED SHIFT TAKES NO MORE ENTRIES. Credit sales, pump tests, own
--      use, discounts and shop sales went into a shift after its close, even
--      after its approval (discounts and shop sales found on 19 Dec): the
--      customer owed more and the attendant's cash-up and the approved books
--      never saw it. Return to tank (270) and cash drops (580) already refused.
--   3  A CREDIT SALE A PUMP COULD NOT DELIVER IS REFUSED. 999,999 L went in on
--      one nozzle. The nozzle's own speed caps it, as it caps a meter (050):
--      its credit sales this shift cannot pass what it could pump since the
--      shift opened (half an hour at least, 15% headroom).
--   4  A VOUCHER IS BILLED ONCE. The same voucher number for the same customer
--      went in twice. Depot loads (bulk_sale_id) carry their invoice number and
--      are kept once by 880.
--   5  A CLOSING METER STANDS. After the close the meters no longer change,
--      whoever connects: the shift math audit caught it, now nothing lets it in.
--
-- A credit sale over the customer's limit is still recorded and flagged to the
-- manager (CREDIT_LIMIT_EXCEEDED): the fuel is already in the truck, and
-- refusing the record would make the attendant short for it.
-- =============================================================================

-- 1 --------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION trg_delivery_received_once() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'RECEIVED' AND NEW.status IS DISTINCT FROM 'RECEIVED' THEN
    RAISE EXCEPTION 'ALREADY_RECEIVED: delivery % is already in the stock and the books; '
      'it cannot be received again.', OLD.delivery_note_no USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS delivery_received_once ON delivery;
CREATE TRIGGER delivery_received_once BEFORE UPDATE OF status ON delivery
  FOR EACH ROW EXECUTE FUNCTION trg_delivery_received_once();

CREATE OR REPLACE FUNCTION trg_delivery_line_received_once() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.received_litres, NEW.rejected_litres, NEW.dip_before_id, NEW.dip_after_id, NEW.sold_during_decant)
       IS DISTINCT FROM
     (OLD.received_litres, OLD.rejected_litres, OLD.dip_before_id, OLD.dip_after_id, OLD.sold_during_decant)
     AND EXISTS (SELECT 1 FROM delivery WHERE id = OLD.delivery_id AND status = 'RECEIVED') THEN
    RAISE EXCEPTION 'ALREADY_RECEIVED: this delivery is already in the stock and the books; '
      'its dips and litres no longer change.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS delivery_line_received_once ON delivery_line;
CREATE TRIGGER delivery_line_received_once BEFORE UPDATE ON delivery_line
  FOR EACH ROW EXECUTE FUNCTION trg_delivery_line_received_once();

-- 2 --------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION trg_entry_needs_open_shift() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v_state text;
BEGIN
  IF NEW.shift_id IS NULL THEN
    RETURN NEW;                      -- a depot load (880) or a record outside a shift
  END IF;
  SELECT state::text INTO v_state FROM shift WHERE id = NEW.shift_id;
  IF v_state IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'SHIFT_NOT_OPEN: that shift is % and takes no more entries. Record it on '
      'the open shift, where the attendant''s statement will count it.',
      COALESCE(lower(v_state), 'unknown') USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['credit_sale', 'pump_test', 'own_use', 'discount_grant', 'dry_sale'] LOOP
    -- 'a_' so it fires first: triggers run in name order, and "the shift is
    -- closed" is the answer, not a price or a holder check.
    EXECUTE format('DROP TRIGGER IF EXISTS a_entry_needs_open_shift ON %I', t);
    EXECUTE format('CREATE TRIGGER a_entry_needs_open_shift BEFORE INSERT ON %I '
                   'FOR EACH ROW EXECUTE FUNCTION trg_entry_needs_open_shift()', t);
  END LOOP;
END $$;

-- 3 and 4 --------------------------------------------------------------------
CREATE OR REPLACE FUNCTION trg_credit_sale_plausible() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v_flow numeric; v_code text; v_opened timestamptz; v_hours numeric; v_max numeric; v_so_far numeric;
BEGIN
  IF NEW.bulk_sale_id IS NULL AND NULLIF(btrim(NEW.voucher_no), '') IS NOT NULL
     AND EXISTS (SELECT 1 FROM credit_sale c
                  WHERE c.tenant_id = NEW.tenant_id AND c.customer_id = NEW.customer_id
                    AND c.bulk_sale_id IS NULL
                    AND upper(btrim(c.voucher_no)) = upper(btrim(NEW.voucher_no))) THEN
    RAISE EXCEPTION 'DUPLICATE_VOUCHER: voucher % is already billed to this customer. '
      'Check the voucher book: a voucher is billed once.', btrim(NEW.voucher_no)
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.shift_id IS NOT NULL AND NEW.nozzle_id IS NOT NULL THEN
    SELECT n.max_flow_lpm, n.code INTO v_flow, v_code FROM nozzle n WHERE n.id = NEW.nozzle_id;
    SELECT opened_at INTO v_opened FROM shift WHERE id = NEW.shift_id;
    v_hours := GREATEST(EXTRACT(epoch FROM (COALESCE(NEW.recorded_at, now()) - v_opened)) / 3600, 0.5);
    v_max := COALESCE(v_flow, 0) * 60 * v_hours * 1.15;
    SELECT COALESCE(sum(litres), 0) INTO v_so_far FROM credit_sale
     WHERE shift_id = NEW.shift_id AND nozzle_id = NEW.nozzle_id;
    IF v_flow > 0 AND v_so_far + NEW.litres > v_max THEN
      RAISE EXCEPTION 'CREDIT_SALE_IMPLAUSIBLE: nozzle % could pump about % L since this shift '
        'opened; credit sales on it would come to % L. Check the litres on the voucher.',
        v_code, round(v_max, 0), round(v_so_far + NEW.litres, 0) USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS credit_sale_plausible ON credit_sale;
CREATE TRIGGER credit_sale_plausible BEFORE INSERT ON credit_sale
  FOR EACH ROW EXECUTE FUNCTION trg_credit_sale_plausible();

-- 5 --------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION trg_meter_reading_stands() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.volume_totalizer, NEW.electronic_totalizer) IS DISTINCT FROM
     (OLD.volume_totalizer, OLD.electronic_totalizer)
     AND EXISTS (SELECT 1 FROM shift WHERE id = OLD.shift_id AND state <> 'OPEN') THEN
    RAISE EXCEPTION 'READING_CLOSED: that meter reading belongs to a closed shift and stands '
      'as read. A wrong reading is corrected on the next shift, with its reason.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS meter_reading_stands ON meter_reading;
CREATE TRIGGER meter_reading_stands BEFORE UPDATE ON meter_reading
  FOR EACH ROW EXECUTE FUNCTION trg_meter_reading_stands();
