-- 760: the books count a day as the station does.
--
-- fn_gl_post dated every journal by the calendar date of its event. A night
-- shift (business date D) closes the morning of D+1, so its sales, cash and
-- stock went into the books on D+1: the last night of a month counted in the
-- next month, and the books never matched the station screens for any range
-- of days (November at the demo station: UGX 644,664 of fuel sales apart).
--
-- Now: a shift's journal on the shift's business date; every other event on
-- the business day it happened in (the site's day_starts_at); a reversal on
-- the day it is made; a closed month still hands on to the next open one.
--
-- Journals already posted keep their dates: posted books are not rewritten.
CREATE OR REPLACE FUNCTION fn_gl_post(p_tenant uuid, p_site uuid, p_source text, p_source_id text,
                                      p_event_at timestamptz, p_memo text, p_lines jsonb,
                                      p_posted_by uuid DEFAULT NULL, p_reverses uuid DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_id uuid; v_date date; v_tz text; v_l jsonb; v_acct uuid; v_amt numeric;
BEGIN
  IF p_source <> 'manual' AND p_reverses IS NULL THEN
    SELECT id INTO v_id FROM gl_journal
     WHERE tenant_id = p_tenant AND source = p_source AND source_id = p_source_id AND reverses_id IS NULL;
    IF FOUND THEN RETURN v_id; END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) l
                  WHERE round((l->>'amount')::numeric, 2) <> 0 OR COALESCE((l->>'qty')::numeric, 0) <> 0) THEN
    RETURN NULL;
  END IF;

  -- The business day, as every station screen counts it, not the calendar day.
  -- A shift's journal belongs to the shift's own business date: a night shift
  -- closes the next morning, and was booked to the next day -- the 31st's night
  -- shift landed in the following month, while the month close waits for
  -- every shift OF that month. Anything else: the business day of the moment
  -- it happened (day_starts_at). A reversal is dated when it is made.
  IF p_source = 'shift' AND p_reverses IS NULL THEN
    SELECT business_date INTO v_date FROM shift WHERE id::text = p_source_id;
  END IF;
  IF v_date IS NULL AND p_site IS NOT NULL THEN
    v_date := fn_business_date(p_site, p_event_at);
  END IF;
  IF v_date IS NULL THEN
    SELECT COALESCE(s.timezone, t.default_tz) INTO v_tz
      FROM tenant t LEFT JOIN site s ON s.id = p_site WHERE t.id = p_tenant;
    v_date := (p_event_at AT TIME ZONE COALESCE(v_tz, 'Africa/Kampala'))::date;
  END IF;
  WHILE EXISTS (SELECT 1 FROM gl_period WHERE tenant_id = p_tenant AND closed_at IS NOT NULL
                   AND period_start = date_trunc('month', v_date)::date) LOOP
    v_date := (date_trunc('month', v_date) + interval '1 month')::date;
  END LOOP;

  INSERT INTO gl_journal (tenant_id, site_id, posting_date, event_at, source, source_id, memo, reverses_id, posted_by)
  VALUES (p_tenant, p_site, v_date, p_event_at, p_source, p_source_id, p_memo, p_reverses, p_posted_by)
  RETURNING id INTO v_id;

  FOR v_l IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    v_amt := round((v_l->>'amount')::numeric, 2);
    CONTINUE WHEN v_amt = 0 AND COALESCE((v_l->>'qty')::numeric, 0) = 0;
    SELECT id INTO v_acct FROM gl_account WHERE tenant_id = p_tenant AND code = v_l->>'code';
    IF v_acct IS NULL THEN
      RAISE EXCEPTION 'UNKNOWN_ACCOUNT: no account % in this company''s chart', v_l->>'code'
        USING ERRCODE = 'foreign_key_violation';
    END IF;
    INSERT INTO gl_line (tenant_id, journal_id, account_id, amount, qty, site_id, customer_id, supplier_id,
                         staff_id, tank_id, item_id, channel_id, product_id, memo, money_account_id)
    VALUES (p_tenant, v_id, v_acct, v_amt, (v_l->>'qty')::numeric,
            COALESCE((v_l->>'site_id')::uuid, p_site), (v_l->>'customer_id')::uuid, (v_l->>'supplier_id')::uuid,
            (v_l->>'staff_id')::uuid, (v_l->>'tank_id')::uuid, (v_l->>'item_id')::uuid,
            (v_l->>'channel_id')::uuid, (v_l->>'product_id')::uuid, v_l->>'memo',
            (v_l->>'money_account_id')::uuid);
  END LOOP;
  RETURN v_id;
END $$;
ALTER FUNCTION fn_gl_post(uuid,uuid,text,text,timestamptz,text,jsonb,uuid,uuid) OWNER TO fcms_ledger;
ALTER FUNCTION fn_gl_post(uuid,uuid,text,text,timestamptz,text,jsonb,uuid,uuid) SECURITY DEFINER;
ALTER FUNCTION fn_gl_post(uuid,uuid,text,text,timestamptz,text,jsonb,uuid,uuid) SET search_path = public, pg_temp;
