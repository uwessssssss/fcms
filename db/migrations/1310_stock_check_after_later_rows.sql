-- =============================================================================
-- 1310  The stock check looks at every row after the new movement, not only
--       at the stock "as of now()" (stress run of 23 Dec 2026).
--
-- Eight depot loads sent at once took tank D1-PMS to -44,649 L: three of eight
-- were accepted where only one fitted. 950's lock made the loads take turns,
-- but the turn read the wrong moment:
--   * a movement is stamped occurred_at = now(), and now() is when its
--     TRANSACTION began;
--   * the commit check read fn_book_stock(tank) -- the stock as of now(),
--     its own start.
-- A load that began before another but committed after it was placed BEFORE
-- it in the running ledger. Its check found its own row, still positive, and
-- never looked at the row after it -- the other load's, now below zero.
-- db/test/concurrent_stock.sh always started the waiting session first, so
-- this order never came up there; concurrent_stock_late.sh makes it.
--
-- Fuel: the lowest running balance from the new movement onwards must stay
-- at or above zero. That is also what a back-dated sale needs: fuel sold on
-- Monday cannot make Wednesday's stock negative.
--
-- Dry stock had the same "as of now()" read and no lock at all: two shop or
-- lubricant sales committing together each saw the stock without the other.
-- It now takes a lock per item and site, and checks everything on hand,
-- later-dated movements included.
-- =============================================================================
CREATE OR REPLACE FUNCTION trg_fuel_stock_not_negative() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v_low numeric; v_code text; v_product text;
BEGIN
  IF fn_movement_sign(NEW.kind) >= 0 AND NEW.signed_litres >= 0 THEN
    RETURN NULL;
  END IF;

  -- (950) One at a time per tank; the second waits for the first to commit.
  PERFORM 1 FROM tank WHERE id = NEW.tank_id FOR UPDATE;
  -- (1310) Every balance from this movement on, rows stamped after it
  -- included -- a later-started load may have committed first.
  SELECT min(r.stock_after) INTO v_low
    FROM fuel_stock_running r
   WHERE r.tank_id = NEW.tank_id
     AND (r.occurred_at, r.movement_id) >= (NEW.occurred_at, NEW.id);
  IF COALESCE(v_low, 0) >= 0 THEN
    RETURN NULL;
  END IF;

  SELECT t.code, p.code INTO v_code, v_product
    FROM tank t JOIN product p ON p.id = t.product_id
   WHERE t.id = NEW.tank_id;

  RAISE EXCEPTION
    'FUEL_STOCK_NEGATIVE: % (%) would go to % litres. Fuel cannot be sold '
    'before it arrives -- either a delivery has not been booked, or this '
    'quantity is wrong. Book the delivery first.',
    v_code, v_product, round(v_low, 3)
    USING ERRCODE = 'check_violation';
END $$;

CREATE OR REPLACE FUNCTION trg_dry_no_negative_stock() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v_hand numeric; v_sku text;
BEGIN
  IF fn_dry_sign(NEW.kind) >= 0 THEN RETURN NULL; END IF;
  -- (1310) One sale of an item at a site at a time, to the end of the
  -- transaction; the next reads this one's.
  PERFORM pg_advisory_xact_lock(1310, hashtext(NEW.item_id::text || NEW.site_id::text));
  -- Everything on hand, later-dated movements included (not "as of now()",
  -- which is when this transaction began).
  v_hand := fn_dry_on_hand(NEW.item_id, NEW.site_id, 'infinity');
  IF v_hand < 0 THEN
    SELECT sku INTO v_sku FROM dry_item WHERE id = NEW.item_id;
    RAISE EXCEPTION
      'DRY_STOCK_NEGATIVE: % would go to % units. Book the delivery or correct '
      'the count before selling it.', v_sku, v_hand
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
