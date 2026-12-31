-- =============================================================================
-- 1320  The last transaction on each terminal and till, per shift
--       (31 Dec 2026).
--
-- Card, mobile money and voucher takings are declared per attendant at the
-- cash-up, as totals. Nothing said where a terminal's shift ENDS on the bank
-- or mobile-money statement, so reconciling meant guessing which of the
-- morning's transactions belonged to the night shift.
--
-- Now, for each shift and each card terminal, mobile-money till and voucher
-- channel of its station, the supervisor may record the ID and amount of the
-- LAST transaction of the shift (from the PDQ's last receipt, the till's
-- statement or the voucher book). The previous shift's last transaction is
-- where this one's start: the statement lines between the two belong to it.
--
-- Optional: the close does not wait for it. Fixed once the shift is closed
-- (DECLARED onward), like everything else the close counted.
-- =============================================================================
CREATE TABLE shift_channel_cutoff (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id),
  site_id          uuid NOT NULL REFERENCES site(id),
  shift_id         uuid NOT NULL REFERENCES shift(id),
  channel_id       uuid NOT NULL REFERENCES payment_channel(id),
  last_txn_ref     text NOT NULL CHECK (length(btrim(last_txn_ref)) BETWEEN 1 AND 64 AND last_txn_ref = btrim(last_txn_ref)),
  last_txn_amount  numeric(16,2) NOT NULL CHECK (last_txn_amount > 0),
  recorded_by      uuid NOT NULL REFERENCES staff(id),
  recorded_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shift_id, channel_id)
);
CREATE INDEX shift_channel_cutoff_channel ON shift_channel_cutoff (channel_id, shift_id);
COMMENT ON TABLE shift_channel_cutoff IS
  'The last transaction of a shift on a card terminal, mobile-money till or voucher channel: where its takings end on the statement (1320).';

CREATE TRIGGER station_scope BEFORE INSERT OR UPDATE ON shift_channel_cutoff
  FOR EACH ROW EXECUTE FUNCTION trg_station_scope();

-- Written only while the shift is open or being counted -- by the function or
-- straight into the table.
CREATE OR REPLACE FUNCTION trg_shift_channel_cutoff_fixed() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v_state shift_state;
BEGIN
  SELECT state INTO v_state FROM shift WHERE id = COALESCE(NEW.shift_id, OLD.shift_id);
  IF v_state NOT IN ('OPEN', 'COUNTING') THEN
    RAISE EXCEPTION 'SHIFT_CLOSED: the shift is closed (%), so its last transactions are fixed.', v_state
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER shift_channel_cutoff_fixed BEFORE INSERT OR UPDATE OR DELETE ON shift_channel_cutoff
  FOR EACH ROW EXECUTE FUNCTION trg_shift_channel_cutoff_fixed();

DO $$ BEGIN
  ALTER TABLE shift_channel_cutoff ENABLE ROW LEVEL SECURITY;
  ALTER TABLE shift_channel_cutoff FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS shift_channel_cutoff_tenant_isolation ON shift_channel_cutoff;
  CREATE POLICY shift_channel_cutoff_tenant_isolation ON shift_channel_cutoff
    USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant());
  GRANT SELECT, INSERT, UPDATE, DELETE ON shift_channel_cutoff TO fcms_app;
  GRANT SELECT ON shift_channel_cutoff TO fcms_readonly, fcms_ledger;
END $$;

-- Record, correct or clear (an empty ID) a channel's last transaction.
CREATE OR REPLACE FUNCTION fn_set_channel_cutoff(p_shift uuid, p_channel uuid, p_ref text,
                                                 p_amount numeric, p_actor uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_shift shift; v_ref text := NULLIF(btrim(p_ref), '');
BEGIN
  SELECT * INTO v_shift FROM shift WHERE id = p_shift;
  IF v_shift.id IS NULL THEN
    RAISE EXCEPTION 'UNKNOWN_SHIFT: no such shift.' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_shift.state NOT IN ('OPEN', 'COUNTING') THEN
    RAISE EXCEPTION 'SHIFT_CLOSED: the shift is closed (%), so its last transactions are fixed.', v_shift.state
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM payment_channel WHERE id = p_channel AND site_id = v_shift.site_id AND is_active) THEN
    RAISE EXCEPTION 'CHANNEL_NOT_AT_SITE: that terminal or till is not one of this station''s.'
      USING ERRCODE = 'check_violation';
  END IF;

  IF v_ref IS NULL THEN
    DELETE FROM shift_channel_cutoff WHERE shift_id = p_shift AND channel_id = p_channel;
    RETURN;
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'CUTOFF_AMOUNT: give the last transaction''s amount as well as its ID (more than 0).'
      USING ERRCODE = 'check_violation';
  END IF;
  IF length(v_ref) > 64 THEN
    RAISE EXCEPTION 'CUTOFF_REF_TOO_LONG: a transaction ID is at most 64 characters.' USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO shift_channel_cutoff (tenant_id, site_id, shift_id, channel_id, last_txn_ref, last_txn_amount, recorded_by)
  VALUES (v_shift.tenant_id, v_shift.site_id, p_shift, p_channel, v_ref, p_amount, p_actor)
  ON CONFLICT (shift_id, channel_id) DO UPDATE
     SET last_txn_ref = EXCLUDED.last_txn_ref, last_txn_amount = EXCLUDED.last_txn_amount,
         recorded_by = EXCLUDED.recorded_by, recorded_at = now();
END $$;

-- Every active channel of the shift's station, with this shift's last
-- transaction and the one recorded on the shift before it (where it starts).
CREATE OR REPLACE FUNCTION fn_shift_channel_cutoffs(p_shift uuid)
RETURNS TABLE (channel_id uuid, code text, name text, kind text, till_number text,
               last_txn_ref text, last_txn_amount numeric, recorded_by text, recorded_at timestamptz,
               previous_ref text, previous_amount numeric, previous_shift_id uuid)
LANGUAGE sql STABLE AS $$
  SELECT pc.id, pc.code, pc.name, pc.kind::text, pc.till_number,
         c.last_txn_ref, c.last_txn_amount, st.full_name, c.recorded_at,
         prev.last_txn_ref, prev.last_txn_amount, prev.shift_id
    FROM shift s
    JOIN payment_channel pc ON pc.site_id = s.site_id AND pc.is_active
    LEFT JOIN shift_channel_cutoff c ON c.shift_id = s.id AND c.channel_id = pc.id
    LEFT JOIN staff st ON st.id = c.recorded_by
    LEFT JOIN LATERAL (
      SELECT pc2.last_txn_ref, pc2.last_txn_amount, pc2.shift_id
        FROM shift_channel_cutoff pc2 JOIN shift s2 ON s2.id = pc2.shift_id
       WHERE pc2.channel_id = pc.id AND s2.opened_at < s.opened_at
       ORDER BY s2.opened_at DESC LIMIT 1
    ) prev ON TRUE
   WHERE s.id = p_shift
   ORDER BY pc.kind, pc.name;
$$;

-- For the bank and mobile-money reconciliation: a ledger line's shift and
-- channel, to its last transaction and the one before. Only a shift's own
-- journal has one; anything else answers no row.
CREATE OR REPLACE FUNCTION fn_channel_cutoff_of(p_journal uuid, p_channel uuid)
RETURNS TABLE (last_txn_ref text, last_txn_amount numeric, previous_ref text, previous_amount numeric)
LANGUAGE sql STABLE AS $$
  SELECT x.last_txn_ref, x.last_txn_amount, x.previous_ref, x.previous_amount
    FROM gl_journal j
    CROSS JOIN LATERAL fn_shift_channel_cutoffs(CASE WHEN j.source = 'shift' THEN j.source_id::uuid END) x
   WHERE j.id = p_journal AND j.source = 'shift' AND x.channel_id = p_channel
     AND x.last_txn_ref IS NOT NULL;
$$;

GRANT EXECUTE ON FUNCTION fn_set_channel_cutoff(uuid, uuid, text, numeric, uuid) TO fcms_app;
GRANT EXECUTE ON FUNCTION fn_channel_cutoff_of(uuid, uuid) TO fcms_app, fcms_readonly;
GRANT EXECUTE ON FUNCTION fn_shift_channel_cutoffs(uuid) TO fcms_app, fcms_readonly;
