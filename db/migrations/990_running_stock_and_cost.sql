-- =============================================================================
-- FCMS v2 -- 990_running_stock_and_cost.sql
--
-- A tank's book stock and moving-average cost at any moment, in one lookup.
--
-- fn_book_stock summed every movement the tank ever had, and
-- fn_weighted_avg_cost walked them one by one in a loop -- on every call. The
-- shift log, the loss report, the books' posting of every movement and every
-- depot load call them, several times a shift. They grew slower every day the
-- system ran: about 1,000 movements a tank on the 90-day demo, so a few
-- milliseconds; tens of thousands after a year, so seconds.
--
-- fuel_stock_running keeps, for each movement, the tank's stock and average
-- cost just after it, in the order the functions always used (occurred_at,
-- id). A new movement adds one row from the one before it. A movement dated
-- before others (a transfer recorded after a sale it preceded) recomputes the
-- tank from that point on. The arithmetic is the loop's, step for step, so
-- the answers are the same to the last digit -- checked at every movement,
-- one second before each, and now, for every tank, before and after.
--
-- Kept by a trigger that runs as fcms_ledger: the application can read the
-- table and cannot write it. The tank is locked (an advisory lock) while a
-- movement is added, so two movements on one tank are applied in turn.
-- =============================================================================

CREATE TABLE IF NOT EXISTS fuel_stock_running (
  movement_id    bigint PRIMARY KEY REFERENCES fuel_movement(id),
  tenant_id      uuid NOT NULL,
  tank_id        uuid NOT NULL,
  occurred_at    timestamptz NOT NULL,
  stock_after    numeric NOT NULL,
  avg_cost_after numeric            -- NULL until the tank has had fuel with a cost
);
CREATE INDEX IF NOT EXISTS fuel_stock_running_at
  ON fuel_stock_running (tank_id, occurred_at DESC, movement_id DESC)
  INCLUDE (stock_after, avg_cost_after);
SELECT fn_apply_tenant_rls('public', 'fuel_stock_running');
GRANT SELECT ON fuel_stock_running TO fcms_app, fcms_readonly;
GRANT SELECT, INSERT, UPDATE ON fuel_stock_running TO fcms_ledger;   -- UPDATE: a back-dated movement recomputes the rows after it
COMMENT ON TABLE fuel_stock_running IS
  'A tank''s stock and moving-average cost just after each movement (990). Kept by trg_fuel_running; read by fn_book_stock and fn_weighted_avg_cost.';

-- Recompute a tank's running figures from a point (occurred_at, id) onwards.
-- The arithmetic is fn_weighted_avg_cost's loop (540), unchanged.
CREATE OR REPLACE FUNCTION fn_fuel_running_from(p_tank uuid, p_at timestamptz, p_id bigint)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_stock numeric := 0;
  v_avg   numeric := NULL;
  r       record;
BEGIN
  SELECT stock_after, avg_cost_after INTO v_stock, v_avg
    FROM fuel_stock_running
   WHERE tank_id = p_tank AND (occurred_at, movement_id) < (p_at, p_id)
   ORDER BY occurred_at DESC, movement_id DESC LIMIT 1;
  IF NOT FOUND THEN
    v_stock := 0;
    v_avg := NULL;
  END IF;

  FOR r IN SELECT id, tenant_id, occurred_at, kind, signed_litres, unit_cost
             FROM fuel_movement
            WHERE tank_id = p_tank AND (occurred_at, id) >= (p_at, p_id)
            ORDER BY occurred_at, id
  LOOP
    IF r.kind IN ('OPENING_BALANCE', 'DELIVERY_IN', 'BULK_IN') AND r.unit_cost > 0 AND r.signed_litres > 0 THEN
      IF v_avg IS NULL OR v_stock <= 0 THEN
        v_avg := r.unit_cost;
      ELSE
        v_avg := (v_stock * v_avg + r.signed_litres * r.unit_cost) / (v_stock + r.signed_litres);
      END IF;
    END IF;
    v_stock := v_stock + r.signed_litres;
    INSERT INTO fuel_stock_running (movement_id, tenant_id, tank_id, occurred_at, stock_after, avg_cost_after)
    VALUES (r.id, r.tenant_id, p_tank, r.occurred_at, v_stock, v_avg)
    ON CONFLICT (movement_id) DO UPDATE
      SET tank_id = EXCLUDED.tank_id, occurred_at = EXCLUDED.occurred_at,
          stock_after = EXCLUDED.stock_after, avg_cost_after = EXCLUDED.avg_cost_after;
  END LOOP;
END $$;
ALTER FUNCTION fn_fuel_running_from(uuid, timestamptz, bigint) OWNER TO fcms_ledger;
ALTER FUNCTION fn_fuel_running_from(uuid, timestamptz, bigint) SECURITY DEFINER;
ALTER FUNCTION fn_fuel_running_from(uuid, timestamptz, bigint) SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION fn_fuel_running_from(uuid, timestamptz, bigint) FROM PUBLIC;

CREATE OR REPLACE FUNCTION trg_fuel_running() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- One movement on a tank at a time: the next reads this one's figures. An
  -- advisory lock on the tank, held to the end of the transaction: a row lock
  -- would need the ledger role to have the right to update tanks.
  PERFORM pg_advisory_xact_lock(990, hashtext(NEW.tank_id::text));
  PERFORM fn_fuel_running_from(NEW.tank_id, NEW.occurred_at, NEW.id);
  RETURN NULL;
END $$;
ALTER FUNCTION trg_fuel_running() OWNER TO fcms_ledger;
ALTER FUNCTION trg_fuel_running() SECURITY DEFINER;
ALTER FUNCTION trg_fuel_running() SET search_path = public, pg_temp;

-- "a_" so it runs before gl_post, which prices the movement at the average.
-- Inserts only: the movements are append-only (fuel_movement_no_update and
-- _no_delete make an update or a delete do nothing).
DROP TRIGGER IF EXISTS a_fuel_running ON fuel_movement;
CREATE TRIGGER a_fuel_running
  AFTER INSERT ON fuel_movement
  FOR EACH ROW EXECUTE FUNCTION trg_fuel_running();

-- Every tank, from its first movement.
DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT DISTINCT tank_id FROM fuel_movement LOOP
    PERFORM fn_fuel_running_from(t.tank_id, '-infinity'::timestamptz, 0);
  END LOOP;
END $$;

-- The same two functions, the same answers, one lookup each.
CREATE OR REPLACE FUNCTION fn_book_stock(p_tank_id uuid, p_at timestamptz DEFAULT now())
RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT r.stock_after FROM fuel_stock_running r
                    WHERE r.tank_id = p_tank_id AND r.occurred_at <= p_at
                    ORDER BY r.occurred_at DESC, r.movement_id DESC LIMIT 1), 0)::numeric(12,3);
$$;

CREATE OR REPLACE FUNCTION fn_weighted_avg_cost(p_tank_id uuid, p_at timestamptz DEFAULT now())
RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT round((SELECT r.avg_cost_after FROM fuel_stock_running r
                 WHERE r.tank_id = p_tank_id AND r.occurred_at <= p_at
                 ORDER BY r.occurred_at DESC, r.movement_id DESC LIMIT 1), 4);
$$;
