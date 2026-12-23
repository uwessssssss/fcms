-- =============================================================================
-- FCMS v2 -- 1300_card_terminal_bank.sql   (card terminals and their banks, 23 Dec 2026)
--
-- A station takes cards on PDQ terminals from several banks: a Stanbic PDQ, an
-- Equity PDQ, and so on. Each bank pays its terminal's takings into an account
-- at that bank.
--
-- Until now a card terminal knew no bank. Its takings were booked at the shift
-- close to 1030 "Card settlements due" for that terminal (610), and nothing
-- ever took them out again: no posting moved them to the bank, and bank
-- reconciliation (630) read only 1010 and 1020, so the money the bank paid in
-- sat on the statement as an item the books did not have, while 1030 grew by
-- every card sale since the station opened.
--
--   payment_channel.money_account_id   the bank account a card terminal pays
--                                      into. Only a card terminal has one, and
--                                      only a BANK account can be it.
--   fn_card_takings_open(account)      the takings of the terminals that pay
--                                      into an account, not yet received:
--                                      one row per terminal per shift.
--   fn_card_settle(...)                the bank paid them in: statement lines
--                                      against takings. Posts
--                                         Dr 1010 bank account   what arrived
--                                         Dr 6100 bank charges   what the bank kept
--                                         Cr 1030 each terminal  the takings
--                                      and matches the statement lines to the
--                                      1010 line, in one step.
--   fn_bank_auto_match                 also settles, for a bank account, each
--                                      terminal's day (and then all its
--                                      terminals' day) against ONE statement
--                                      credit of exactly that amount within the
--                                      bank's 5 days. A credit that differs (a
--                                      fee taken off) is left for a person.
--
-- Nothing already posted changes. A shift still books card to 1030 per
-- terminal; a terminal without a bank account works as before and its takings
-- stay in 1030 until someone names its bank.
--
-- A settlement is like a statement item posted from the reconciliation (630):
-- its match made a journal, so it is not undone by undoing the match (1040).
-- =============================================================================

-- ---------------------------------------------------------------------------
-- The bank a terminal pays into.
-- ---------------------------------------------------------------------------
ALTER TABLE payment_channel ADD COLUMN money_account_id uuid REFERENCES money_account(id);
ALTER TABLE payment_channel ADD CONSTRAINT only_a_card_terminal_names_its_bank
  CHECK (money_account_id IS NULL OR kind = 'CARD');
COMMENT ON COLUMN payment_channel.money_account_id IS
  'For a card terminal (PDQ): the bank account its takings are paid into. Its takings '
  'are matched against that account''s statement. Empty: not named yet; the takings '
  'wait in 1030 Card settlements due.';
CREATE INDEX ON payment_channel (money_account_id) WHERE money_account_id IS NOT NULL;

CREATE OR REPLACE FUNCTION trg_card_terminal_bank() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.money_account_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM money_account
        WHERE id = NEW.money_account_id AND tenant_id = NEW.tenant_id AND kind = 'BANK') THEN
    RAISE EXCEPTION 'NOT_A_BANK_ACCOUNT: a card terminal pays into one of the company''s bank accounts, not a wallet'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER card_terminal_bank BEFORE INSERT OR UPDATE OF money_account_id, kind ON payment_channel
  FOR EACH ROW EXECUTE FUNCTION trg_card_terminal_bank();

-- ---------------------------------------------------------------------------
-- Settlements: what the bank paid in, against which takings.
-- ---------------------------------------------------------------------------
CREATE TABLE card_settlement (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id),
  money_account_id uuid NOT NULL REFERENCES money_account(id),
  takings          numeric(16,2) NOT NULL CHECK (takings > 0),
  received         numeric(16,2) NOT NULL CHECK (received > 0),
  fee              numeric(16,2) NOT NULL CHECK (fee >= 0),
  kind             text NOT NULL CHECK (kind IN ('AUTO', 'MANUAL')),
  journal_id       uuid REFERENCES gl_journal(id),
  bank_match_id    uuid REFERENCES bank_match(id),
  note             text,
  settled_by       uuid REFERENCES staff(id),
  settled_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fee_is_what_the_bank_kept CHECK (fee = takings - received)
);
CREATE TABLE card_settlement_takings (
  settlement_id uuid NOT NULL REFERENCES card_settlement(id),
  gl_line_id    bigint NOT NULL REFERENCES gl_line(id),
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  PRIMARY KEY (settlement_id, gl_line_id)
);
-- A sale paid by card is received once.
CREATE UNIQUE INDEX card_takings_received_once ON card_settlement_takings (gl_line_id);

-- A station keeps its own accounts (660): the same rule for its settlements.
CREATE TRIGGER trg_card_settlement_money_scope BEFORE INSERT OR UPDATE ON card_settlement
  FOR EACH ROW EXECUTE FUNCTION trg_money_scope();

-- ---------------------------------------------------------------------------
-- The takings not yet received, of the terminals paying into an account: one
-- row per terminal per journal (a shift), the 1030 lines it booked. A journal
-- that was reversed (a voided shift) and its reversal are left out: together
-- they are nothing. A settlement's own credits are not takings.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_card_takings_open(p_account uuid)
RETURNS TABLE (channel_id uuid, terminal text, till_number text, site_id uuid, on_date date,
               journal_id uuid, memo text, amount numeric, gl_line_ids bigint[])
LANGUAGE sql STABLE AS $$
  SELECT pc.id, pc.name, pc.till_number, pc.site_id, j.posting_date, j.id, j.memo,
         SUM(l.amount), array_agg(l.id ORDER BY l.id)
    FROM payment_channel pc
    JOIN gl_account a ON a.tenant_id = pc.tenant_id AND a.code = '1030'
    JOIN gl_line l ON l.account_id = a.id AND l.channel_id = pc.id
    JOIN gl_journal j ON j.id = l.journal_id
   WHERE pc.money_account_id = p_account
     AND j.source <> 'card_settlement'
     AND j.reverses_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM gl_journal r WHERE r.reverses_id = j.id)
     AND NOT EXISTS (SELECT 1 FROM card_settlement_takings t WHERE t.gl_line_id = l.id)
   GROUP BY pc.id, pc.name, pc.till_number, pc.site_id, j.posting_date, j.id, j.memo
  HAVING SUM(l.amount) > 0
   ORDER BY j.posting_date, pc.name, j.id
$$;

-- ---------------------------------------------------------------------------
-- The settlement itself: by a person from the reconciliation (MANUAL), or by
-- the automatic match run by someone allowed to match (AUTO). Either way the
-- person is the signed-in user, and an accountant, manager or head office.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_card_settle(p_account uuid, p_lines uuid[], p_takings bigint[],
                                          p_actor uuid, p_note text DEFAULT NULL, p_kind text DEFAULT 'MANUAL')
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  ma money_account%ROWTYPE; v_received numeric; v_takings numeric; v_fee numeric; v_id uuid;
  v_j uuid; v_book bigint; v_match uuid; v_at timestamptz; v_site uuid; v_lines jsonb; v_names text;
  v_open int; v_asked int; v_role staff_role; v_tenant uuid;
BEGIN
  v_tenant := fn_ledger_actor(p_actor);   -- (650) the signed-in user, in that company
  SELECT role INTO v_role FROM staff WHERE id = p_actor AND is_active;
  IF v_role IS NULL OR v_role NOT IN ('ACCOUNTANT', 'MANAGER', 'HEAD_OFFICE', 'DIRECTOR') THEN
    RAISE EXCEPTION 'NOT_AUTHORISED: card takings are received by an accountant, manager or head office'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_kind NOT IN ('AUTO', 'MANUAL') THEN
    RAISE EXCEPTION 'INVALID_KIND: %', p_kind USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO ma FROM money_account WHERE id = p_account AND tenant_id = v_tenant;
  IF NOT FOUND OR NOT fn_money_scope_ok(p_account) THEN
    RAISE EXCEPTION 'UNKNOWN_ACCOUNT: no such bank account' USING ERRCODE = 'no_data_found';
  END IF;
  IF ma.kind <> 'BANK' THEN
    RAISE EXCEPTION 'NOT_A_BANK_ACCOUNT: card takings are paid into a bank account, not a wallet'
      USING ERRCODE = 'check_violation';
  END IF;
  IF COALESCE(array_length(p_lines, 1), 0) = 0 OR COALESCE(array_length(p_takings, 1), 0) = 0 THEN
    RAISE EXCEPTION 'MATCH_NEEDS_BOTH: pick what the bank paid in and the takings it paid for'
      USING ERRCODE = 'check_violation';
  END IF;
  -- One settlement at a time on an account: two people (or a person and the
  -- automatic match) must not both receive the same takings.
  PERFORM pg_advisory_xact_lock(hashtext('card_settlement:' || p_account::text));

  -- What arrived: credits on this account's statement, not matched yet.
  IF EXISTS (SELECT 1 FROM unnest(p_lines) x
              WHERE NOT EXISTS (SELECT 1 FROM bank_statement_line sl
                                 WHERE sl.id = x AND sl.money_account_id = p_account AND sl.amount > 0)) THEN
    RAISE EXCEPTION 'NOT_A_CREDIT: card takings arrive as money in on this account''s statement'
      USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_lines) x WHERE x IN (SELECT line_id FROM v_bank_matched_statement)) THEN
    RAISE EXCEPTION 'ALREADY_MATCHED: one of those statement lines is matched already' USING ERRCODE = 'check_violation';
  END IF;
  SELECT SUM(amount), max(txn_date) INTO v_received, v_at
    FROM (SELECT DISTINCT sl.id, sl.amount, (sl.txn_date + time '12:00') AT TIME ZONE 'Africa/Kampala' AS txn_date
            FROM bank_statement_line sl WHERE sl.id = ANY(p_lines)) s;

  -- What it paid for: open takings of the terminals that pay into THIS account.
  SELECT count(*) INTO v_asked FROM (SELECT DISTINCT x FROM unnest(p_takings) x) d;
  SELECT count(*), COALESCE(SUM(l.amount), 0) INTO v_open, v_takings
    FROM (SELECT DISTINCT x FROM unnest(p_takings) x) d
    JOIN gl_line l ON l.id = d.x
   WHERE d.x IN (SELECT unnest(o.gl_line_ids) FROM fn_card_takings_open(p_account) o);
  IF v_open <> v_asked THEN
    RAISE EXCEPTION 'NOT_OPEN_TAKINGS: some of those are not card takings of a terminal paying into this account, or were received already'
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_takings <= 0 THEN
    RAISE EXCEPTION 'NOT_OPEN_TAKINGS: the takings picked come to nothing' USING ERRCODE = 'check_violation';
  END IF;
  v_fee := v_takings - v_received;
  IF v_fee < 0 THEN
    RAISE EXCEPTION 'BANK_PAID_MORE: the bank paid in %, more than the % of takings picked. Pick the rest of the takings it paid for',
      v_received, v_takings USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO card_settlement (tenant_id, money_account_id, takings, received, fee, kind, note, settled_by)
  VALUES (ma.tenant_id, p_account, v_takings, v_received, v_fee, p_kind, NULLIF(trim(p_note), ''), p_actor)
  RETURNING id INTO v_id;
  INSERT INTO card_settlement_takings (settlement_id, gl_line_id, tenant_id)
  SELECT DISTINCT v_id, x, ma.tenant_id FROM unnest(p_takings) x;

  -- The journal: each terminal's takings out of 1030, at its own station.
  SELECT string_agg(DISTINCT pc.name, ', ' ORDER BY pc.name), min(pc.site_id::text)::uuid INTO v_names, v_site
    FROM gl_line l JOIN payment_channel pc ON pc.id = l.channel_id WHERE l.id = ANY(p_takings);
  SELECT jsonb_agg(jsonb_build_object('code', '1030', 'amount', -t.amount, 'channel_id', t.channel_id,
                                      'site_id', t.site_id, 'memo', 'Received from the bank: ' || t.name))
    INTO v_lines
    FROM (SELECT pc.id AS channel_id, pc.site_id, pc.name, SUM(l.amount) AS amount
            FROM gl_line l JOIN payment_channel pc ON pc.id = l.channel_id
           WHERE l.id = ANY(p_takings) GROUP BY pc.id, pc.site_id, pc.name) t;
  v_lines := v_lines
    || jsonb_build_array(fn_money_account_line(p_account, v_received, 'Card takings: ' || v_names))
    || CASE WHEN v_fee > 0
            THEN jsonb_build_array(jsonb_build_object('code', '6100', 'amount', v_fee,
                                   'memo', 'Card charges kept by ' || ma.institution || ': ' || v_names))
            ELSE '[]'::jsonb END;
  v_j := fn_gl_post(ma.tenant_id, COALESCE(ma.site_id, v_site), 'card_settlement', v_id::text, v_at,
                    'Card takings from ' || v_names || ' paid into ' || ma.name, v_lines, p_actor);
  SELECT l.id INTO v_book FROM gl_line l JOIN gl_account a ON a.id = l.account_id
   WHERE l.journal_id = v_j AND a.code = '1010';
  v_match := fn_bank_match(p_account, p_lines, ARRAY[v_book], 'POSTED', p_actor,
                           COALESCE(NULLIF(trim(p_note), ''), 'Card takings: ' || v_names
                             || CASE WHEN v_fee > 0 THEN ' (bank kept ' || v_fee || ')' ELSE '' END));
  UPDATE card_settlement SET journal_id = v_j, bank_match_id = v_match WHERE id = v_id;
  RETURN v_id;
END $$;

-- ---------------------------------------------------------------------------
-- Automatic matching, as in 670, and then the card takings of a bank account.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_bank_auto_match(p_account uuid, p_actor uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE plpgsql
AS $function$
DECLARE r record; v_line uuid; n int := 0; v_kind text; v_lines uuid[]; v_sum numeric;
BEGIN
  SELECT kind INTO v_kind FROM money_account WHERE id = p_account;
  -- (670) A wallet is matched by shift window FIRST. Matching one payment to one
  -- book line by amount alone, before that, could take a same-amount payment
  -- from another shift's window (two customers paying 37,900 on one day) and
  -- leave two shifts unmatchable. Found by the November 2026 audit, seed 97.
  IF v_kind = 'MOBILE_MONEY' THEN
    -- A shift's MoMo in the books (dated at its close) against the payments
    -- the statement timed between its open and its close.
    FOR r IN SELECT sh.id AS shift_id, sh.opened_at, sh.closed_at, array_agg(b.gl_line_id) AS ids,
                    SUM(b.amount) AS total
               FROM fn_money_account_book(p_account) b
               JOIN gl_line l ON l.id = b.gl_line_id JOIN gl_journal j ON j.id = l.journal_id
               JOIN shift sh ON j.source = 'shift' AND sh.id::text = j.source_id
              WHERE b.gl_line_id NOT IN (SELECT gl_line_id FROM v_bank_matched_book) AND b.amount > 0
              GROUP BY sh.id, sh.opened_at, sh.closed_at LOOP
      SELECT array_agg(sl.id), SUM(sl.amount) INTO v_lines, v_sum FROM bank_statement_line sl
       WHERE sl.money_account_id = p_account AND sl.txn_at >= r.opened_at AND sl.txn_at < r.closed_at
         AND sl.amount > 0 AND sl.id NOT IN (SELECT line_id FROM v_bank_matched_statement)
      HAVING SUM(sl.amount) = r.total;
      IF v_lines IS NOT NULL THEN
        PERFORM fn_bank_match(p_account, v_lines, r.ids, 'AUTO', p_actor, 'Shift total');
        n := n + 1;
      END IF;
      v_lines := NULL;
    END LOOP;
  END IF;

  FOR r IN SELECT b.* FROM fn_money_account_book(p_account) b
            WHERE b.gl_line_id NOT IN (SELECT gl_line_id FROM v_bank_matched_book)
            ORDER BY b.on_date, b.gl_line_id LOOP
    SELECT sl.id INTO v_line FROM bank_statement_line sl
     WHERE sl.money_account_id = p_account AND sl.amount = r.amount
       AND sl.txn_date BETWEEN r.on_date - CASE v_kind WHEN 'BANK' THEN 1 ELSE 0 END
                           AND r.on_date + CASE v_kind WHEN 'BANK' THEN 5 ELSE 0 END
       AND sl.id NOT IN (SELECT line_id FROM v_bank_matched_statement)
     ORDER BY (r.memo IS NOT NULL AND (position(sl.reference IN r.memo) > 0 AND sl.reference <> '')) DESC,
              abs(sl.txn_date - r.on_date), sl.line_no
     LIMIT 1;
    IF v_line IS NOT NULL THEN
      PERFORM fn_bank_match(p_account, ARRAY[v_line], ARRAY[r.gl_line_id], 'AUTO', p_actor);
      n := n + 1;
    END IF;
  END LOOP;

  IF v_kind = 'MOBILE_MONEY' THEN
    -- Day totals, for statements without times.
    FOR r IN SELECT b.on_date, array_agg(b.gl_line_id) AS ids, SUM(b.amount) AS total
               FROM fn_money_account_book(p_account) b
              WHERE b.gl_line_id NOT IN (SELECT gl_line_id FROM v_bank_matched_book) AND b.amount > 0
              GROUP BY b.on_date LOOP
      SELECT array_agg(sl.id), SUM(sl.amount) INTO v_lines, v_sum FROM bank_statement_line sl
       WHERE sl.money_account_id = p_account AND sl.txn_date = r.on_date AND sl.amount > 0 AND sl.txn_at IS NULL
         AND sl.id NOT IN (SELECT line_id FROM v_bank_matched_statement)
      HAVING SUM(sl.amount) = r.total;
      IF v_lines IS NOT NULL THEN
        PERFORM fn_bank_match(p_account, v_lines, r.ids, 'AUTO', p_actor, 'Day total ' || r.on_date);
        n := n + 1;
      END IF;
      v_lines := NULL;
    END LOOP;
  END IF;

  IF v_kind = 'BANK' AND EXISTS (SELECT 1 FROM staff WHERE id = p_actor AND is_active
                                    AND role IN ('ACCOUNTANT', 'MANAGER', 'HEAD_OFFICE', 'DIRECTOR')) THEN
    -- (1300) Card takings. A bank pays a terminal's day in one credit, usually
    -- the next day: each terminal's day first, its till number in the
    -- statement's text or reference first, then the nearest date. Then a day of
    -- ALL the account's terminals together, for a bank that pays them as one.
    -- Only a credit of exactly the takings: one with a fee taken off is a
    -- person's to receive (fn_card_settle), with the fee shown. Receiving
    -- posts to the books in someone's name, so it needs the person running it.
    FOR r IN SELECT o.channel_id, o.on_date, max(o.till_number) AS till, SUM(l.amount) AS total,
                    array_agg(x ORDER BY x) AS ids
               FROM fn_card_takings_open(p_account) o CROSS JOIN LATERAL unnest(o.gl_line_ids) x
               JOIN gl_line l ON l.id = x
              GROUP BY o.channel_id, o.on_date
              ORDER BY o.on_date, o.channel_id LOOP
      SELECT sl.id INTO v_line FROM bank_statement_line sl
       WHERE sl.money_account_id = p_account AND sl.amount = r.total
         AND sl.txn_date BETWEEN r.on_date AND r.on_date + 5
         AND sl.id NOT IN (SELECT line_id FROM v_bank_matched_statement)
       ORDER BY (r.till IS NOT NULL AND r.till <> ''
                 AND (position(r.till IN sl.reference) > 0 OR position(r.till IN sl.description) > 0)) DESC,
                sl.txn_date - r.on_date, sl.line_no
       LIMIT 1;
      IF v_line IS NOT NULL THEN
        PERFORM fn_card_settle(p_account, ARRAY[v_line], r.ids, p_actor, NULL, 'AUTO');
        n := n + 1;
      END IF;
      v_line := NULL;
    END LOOP;
    FOR r IN SELECT o.on_date, SUM(l.amount) AS total, array_agg(x ORDER BY x) AS ids
               FROM fn_card_takings_open(p_account) o CROSS JOIN LATERAL unnest(o.gl_line_ids) x
               JOIN gl_line l ON l.id = x
              GROUP BY o.on_date
             HAVING count(DISTINCT o.channel_id) > 1
              ORDER BY o.on_date LOOP
      SELECT sl.id INTO v_line FROM bank_statement_line sl
       WHERE sl.money_account_id = p_account AND sl.amount = r.total
         AND sl.txn_date BETWEEN r.on_date AND r.on_date + 5
         AND sl.id NOT IN (SELECT line_id FROM v_bank_matched_statement)
       ORDER BY sl.txn_date - r.on_date, sl.line_no
       LIMIT 1;
      IF v_line IS NOT NULL THEN
        PERFORM fn_card_settle(p_account, ARRAY[v_line], r.ids, p_actor, NULL, 'AUTO');
        n := n + 1;
      END IF;
      v_line := NULL;
    END LOOP;
  END IF;
  RETURN n;
END $function$;

-- ---------------------------------------------------------------------------
-- Rights. The settlement writes the books, so it runs as the ledger (as
-- fn_bank_post_statement_line does) and checks the person itself; the app
-- reads.
-- ---------------------------------------------------------------------------
GRANT SELECT ON card_settlement, card_settlement_takings TO fcms_app;
GRANT SELECT, INSERT, UPDATE ON card_settlement TO fcms_ledger;
GRANT SELECT, INSERT ON card_settlement_takings TO fcms_ledger;
ALTER FUNCTION fn_card_settle(uuid,uuid[],bigint[],uuid,text,text) OWNER TO fcms_ledger;
ALTER FUNCTION fn_card_settle(uuid,uuid[],bigint[],uuid,text,text) SECURITY DEFINER;
ALTER FUNCTION fn_card_settle(uuid,uuid[],bigint[],uuid,text,text) SET search_path = public, pg_temp;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fcms_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION fn_card_settle(uuid,uuid[],bigint[],uuid,text,text) TO fcms_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION fn_card_takings_open(uuid) TO fcms_app';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fcms_readonly') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION fn_card_takings_open(uuid) TO fcms_readonly';
  END IF;
END $$;
