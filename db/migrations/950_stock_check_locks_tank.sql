-- =============================================================================
-- FCMS v2 -- 950_stock_check_locks_tank.sql
--
-- Fuel never goes below zero, even when two loads from the same tank are
-- committed at the same moment. The check (130) read the stock without a
-- lock: each transaction saw the other's load as not yet there, both passed,
-- and the book went negative. The tank row is now locked for the check.
-- Tested with two live sessions: db/test/concurrent_stock.sh.
-- =============================================================================

CREATE OR REPLACE FUNCTION trg_fuel_stock_not_negative() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v_stock numeric; v_code text; v_product text;
BEGIN
  IF fn_movement_sign(NEW.kind) >= 0 AND NEW.signed_litres >= 0 THEN
    RETURN NULL;
  END IF;

  -- (950) One at a time per tank. This runs at commit; without the lock two
  -- loads from one tank committing together each saw the stock without the
  -- other and both passed, leaving the book below zero. The second now waits
  -- for the first to commit, and reads the stock with it taken out.
  PERFORM 1 FROM tank WHERE id = NEW.tank_id FOR UPDATE;
  v_stock := fn_book_stock(NEW.tank_id);
  IF v_stock >= 0 THEN
    RETURN NULL;
  END IF;

  SELECT t.code, p.code INTO v_code, v_product
    FROM tank t JOIN product p ON p.id = t.product_id
   WHERE t.id = NEW.tank_id;

  RAISE EXCEPTION
    'FUEL_STOCK_NEGATIVE: % (%) would go to % litres. Fuel cannot be sold '
    'before it arrives -- either a delivery has not been booked, or this '
    'quantity is wrong. Book the delivery first.',
    v_code, v_product, round(v_stock, 3)
    USING ERRCODE = 'check_violation';
END $$;
