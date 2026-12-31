-- =============================================================================
-- FCMS -- test/channel_cutoff.sql   (1320, 31 Dec 2026)
--
-- Each card terminal, mobile-money till and voucher channel of a station
-- records, for each shift, the ID and amount of its LAST transaction: where
-- that shift's takings end on the bank or mobile-money statement, and the
-- next shift's begin. Optional; fixed once the shift is closed.
--   1  recorded on an open shift; recorded again it is corrected, one row
--   2  the ID is trimmed; an ID needs its amount, and the amount is above 0
--   3  a channel of another site is refused
--   4  an empty ID clears it
--   5  on a closed shift it cannot be recorded, changed or cleared,
--      by the function or by writing the table
--   6  the shift's list: every active channel of the site, with this
--      shift's last transaction and the one before it (where it starts)
--   7  the reconciliation finds it from a ledger line's journal and channel
-- Run AFTER the seeds. Rolls back.
-- =============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
BEGIN;
SELECT set_config('app.tenant_id', '0a000000-0000-4000-8000-000000000001', true) \gset
SELECT set_config('app.staff_id', '10000000-0000-4000-8000-000000000002', true) \gset

CREATE FUNCTION pg_temp.refused(p_sql text, p_code text, p_what text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE p_code || '%' THEN RAISE EXCEPTION 'CUTOFF %: refused, but with: %', p_what, SQLERRM; END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'CUTOFF %: was allowed', p_what;
END $$;

DO $$
DECLARE
  sup  uuid := '10000000-0000-4000-8000-000000000002';
  sh   uuid := (SELECT id FROM shift WHERE state = 'OPEN' AND site_id = '0b000000-0000-4000-8000-000000000001' LIMIT 1);
  done uuid := (SELECT id FROM shift WHERE state IN ('DECLARED', 'APPROVED', 'POSTED')
                   AND site_id = '0b000000-0000-4000-8000-000000000001' ORDER BY closed_at DESC LIMIT 1);
  momo uuid := (SELECT id FROM payment_channel WHERE code = 'MTN_MOMO');
  card uuid := (SELECT id FROM payment_channel WHERE code = 'VISA_MC');
  other uuid;
  n int; r record;
BEGIN
  IF sh IS NULL OR done IS NULL THEN RAISE EXCEPTION 'CUTOFF: the seeds need an open and a closed shift (open %, closed %)', sh, done; END IF;

  PERFORM fn_set_channel_cutoff(sh, momo, 'MP231231.0912.A81', 25000, sup);
  PERFORM fn_set_channel_cutoff(sh, momo, '  MP231231.0955.C07 ', 18500, sup);
  SELECT count(*) INTO n FROM shift_channel_cutoff WHERE shift_id = sh AND channel_id = momo;
  IF n <> 1 THEN RAISE EXCEPTION 'CUTOFF 1: % rows after a correction', n; END IF;
  SELECT * INTO r FROM shift_channel_cutoff WHERE shift_id = sh AND channel_id = momo;
  IF r.last_txn_ref <> 'MP231231.0955.C07' OR r.last_txn_amount <> 18500 THEN
    RAISE EXCEPTION 'CUTOFF 1-2: kept %, %', r.last_txn_ref, r.last_txn_amount;
  END IF;
  RAISE NOTICE 'ok  1: recorded on an open shift; corrected in place, one row';

  PERFORM pg_temp.refused(format('SELECT fn_set_channel_cutoff(%L, %L, %L, NULL, %L)', sh, card, 'RRN 004512', sup),
                          'CUTOFF_AMOUNT', '2 (an ID without its amount)');
  PERFORM pg_temp.refused(format('SELECT fn_set_channel_cutoff(%L, %L, %L, 0, %L)', sh, card, 'RRN 004512', sup),
                          'CUTOFF_AMOUNT', '2 (an amount of 0)');
  RAISE NOTICE 'ok  2: the ID is trimmed; an ID needs an amount above 0';

  INSERT INTO payment_channel (tenant_id, site_id, code, name, kind)
  VALUES ('0a000000-0000-4000-8000-000000000001', '0b000000-0000-4000-8000-000000000002', 'DEPOT_PDQ', 'Depot PDQ', 'CARD')
  RETURNING id INTO other;
  PERFORM pg_temp.refused(format('SELECT fn_set_channel_cutoff(%L, %L, %L, 100, %L)', sh, other, 'X1', sup),
                          'CHANNEL_NOT_AT_SITE', '3 (another site''s channel)');
  RAISE NOTICE 'ok  3: a channel of another site is refused';

  PERFORM fn_set_channel_cutoff(sh, card, 'RRN 004512', 120000, sup);
  PERFORM fn_set_channel_cutoff(sh, card, '  ', NULL, sup);
  IF EXISTS (SELECT 1 FROM shift_channel_cutoff WHERE shift_id = sh AND channel_id = card) THEN
    RAISE EXCEPTION 'CUTOFF 4: an empty ID did not clear it';
  END IF;
  RAISE NOTICE 'ok  4: an empty ID clears it';

  PERFORM pg_temp.refused(format('SELECT fn_set_channel_cutoff(%L, %L, %L, 100, %L)', done, momo, 'LATE-1', sup),
                          'SHIFT_CLOSED', '5 (recorded on a closed shift)');
  PERFORM pg_temp.refused(format('INSERT INTO shift_channel_cutoff (tenant_id, site_id, shift_id, channel_id, last_txn_ref, last_txn_amount, recorded_by)
                                  VALUES (%L, %L, %L, %L, %L, 100, %L)',
                                 '0a000000-0000-4000-8000-000000000001', '0b000000-0000-4000-8000-000000000001', done, momo, 'LATE-2', sup),
                          'SHIFT_CLOSED', '5 (written into the table on a closed shift)');
  RAISE NOTICE 'ok  5: a closed shift''s last transactions cannot be recorded or changed';

  -- The earlier, closed shift carried MoMo's previous cut-off: written as it
  -- would have been while that shift was open (the guard paused for setup).
  ALTER TABLE shift_channel_cutoff DISABLE TRIGGER shift_channel_cutoff_fixed;
  INSERT INTO shift_channel_cutoff (tenant_id, site_id, shift_id, channel_id, last_txn_ref, last_txn_amount, recorded_by)
  VALUES ('0a000000-0000-4000-8000-000000000001', '0b000000-0000-4000-8000-000000000001', done, momo, 'MP231230.2150.Z19', 7000, sup);
  ALTER TABLE shift_channel_cutoff ENABLE TRIGGER shift_channel_cutoff_fixed;

  SELECT count(*) INTO n FROM fn_shift_channel_cutoffs(sh);
  IF n <> (SELECT count(*) FROM payment_channel WHERE site_id = '0b000000-0000-4000-8000-000000000001' AND is_active) THEN
    RAISE EXCEPTION 'CUTOFF 6: % rows, not one per active channel of the site', n;
  END IF;
  SELECT * INTO r FROM fn_shift_channel_cutoffs(sh) WHERE channel_id = momo;
  IF r.last_txn_ref IS DISTINCT FROM 'MP231231.0955.C07' OR r.previous_ref IS DISTINCT FROM 'MP231230.2150.Z19' THEN
    RAISE EXCEPTION 'CUTOFF 6: MoMo shows % after %', r.last_txn_ref, r.previous_ref;
  END IF;
  SELECT * INTO r FROM fn_shift_channel_cutoffs(sh) WHERE channel_id = card;
  IF r.last_txn_ref IS NOT NULL THEN RAISE EXCEPTION 'CUTOFF 6: the card shows % after it was cleared', r.last_txn_ref; END IF;
  RAISE NOTICE 'ok  6: one row per active channel, with this shift''s last transaction and the one before';

  -- 7: the reconciliation finds it from a ledger line's journal and channel.
  INSERT INTO gl_journal (tenant_id, site_id, posting_date, event_at, source, source_id, memo, posted_by)
  VALUES ('0a000000-0000-4000-8000-000000000001', '0b000000-0000-4000-8000-000000000001', current_date, now(),
          'shift', sh::text, 'cut-off test', sup)
  RETURNING id INTO other;
  SELECT * INTO r FROM fn_channel_cutoff_of(other, momo);
  IF r.last_txn_ref IS DISTINCT FROM 'MP231231.0955.C07' OR r.previous_ref IS DISTINCT FROM 'MP231230.2150.Z19' THEN
    RAISE EXCEPTION 'CUTOFF 7: a ledger line of the shift found %, after %', r.last_txn_ref, r.previous_ref;
  END IF;
  IF EXISTS (SELECT 1 FROM fn_channel_cutoff_of(other, card)) THEN
    RAISE EXCEPTION 'CUTOFF 7: a channel with nothing recorded answered a row';
  END IF;
  RAISE NOTICE 'ok  7: a ledger line of the shift finds its channel''s last transaction and the one before';
END $$;

ROLLBACK;
