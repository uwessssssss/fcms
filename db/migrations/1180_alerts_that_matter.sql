-- =============================================================================
-- FCMS v2 -- 1180_alerts_that_matter.sql   (status review of 19 Dec 2026, item 2)
--
-- The 90-day demo ended with 202 open alerts, 25 of them CRITICAL, and both
-- sites always showing "needs attention". Most of it was one fact said again:
--
--   SHORTAGE_CARRY_EXCEEDED  150 open: one per nozzle an owing attendant was
--                            given, every shift, for the same debt.
--   CREDIT_LIMIT_EXCEEDED     10 open: one per sale for the same customer.
--   CASH_SHORT                11 CRITICAL: every shortage over 20,000, though
--                            each one is already charged to the attendant.
--
-- Now:
--   1  ONE OPEN ALERT PER FACT. An attendant over the carry limit, or a
--      customer over their credit limit, has one open alert. A later raise
--      while it is open updates it (latest figures, how many times, which
--      shift) instead of adding another. Once someone clears it, the next
--      raise opens a new one: the reminder after a clear is wanted.
--   2  CRITICAL MEANS A MANAGER MUST LOOK. A cash shortage is charged to the
--      attendant at the close, so on its own it is a WARN. What a manager must
--      act on is an attendant whose debt has passed the carry limit: that is
--      now CRITICAL. A stock variance outside tolerance, a load sold below
--      cost, broken seals, a transit loss, water and an opening that is not
--      the last close stay CRITICAL as raised.
--
-- Alerts already open are left as they are: a flag is cleared by a named
-- person (1100), so this changes what is raised from now on. A fresh demo
-- (tools/sim/run.sh) shows the result.
-- =============================================================================

CREATE OR REPLACE FUNCTION fn_raise_flag(p_tenant uuid, p_site uuid, p_shift uuid,
                                         p_entity text, p_entity_id text, p_code text,
                                         p_level severity, p_detail jsonb DEFAULT '{}'::jsonb)
RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE
  v_level severity := p_level;
  v_key   text;
  v_id    bigint;
BEGIN
  -- 2: what a manager must act on
  v_level := CASE p_code
               WHEN 'CASH_SHORT'              THEN 'WARN'::severity
               WHEN 'SHORTAGE_CARRY_EXCEEDED' THEN 'CRITICAL'::severity
               ELSE p_level
             END;

  -- 1: the fact an alert is about, where one fact can be raised many times
  v_key := CASE p_code
             WHEN 'SHORTAGE_CARRY_EXCEEDED' THEN p_detail->>'attendant_id'
             WHEN 'CREDIT_LIMIT_EXCEEDED'   THEN COALESCE(p_detail->>'customer_id', p_detail->>'customer')
           END;

  IF v_key IS NOT NULL THEN
    -- two raises at once for the same fact must not both insert
    PERFORM pg_advisory_xact_lock(hashtextextended('flag:' || p_tenant::text || ':' || p_code || ':' || v_key, 0));
    SELECT id INTO v_id
      FROM exception_flag
     WHERE tenant_id = p_tenant AND site_id = p_site AND code = p_code
       AND resolved_at IS NULL AND detail->>'subject' = v_key
     ORDER BY id
     LIMIT 1;
    IF v_id IS NOT NULL THEN
      UPDATE exception_flag
         SET detail = detail || p_detail
                     || jsonb_build_object('subject', v_key,
                                           'times', COALESCE((detail->>'times')::int, 1) + 1,
                                           'last_raised_at', now(),
                                           'last_shift_id', p_shift,
                                           'last_entity_id', p_entity_id)
       WHERE id = v_id;
      RETURN v_id;
    END IF;
  END IF;

  INSERT INTO exception_flag (tenant_id, site_id, shift_id, entity, entity_id,
                              code, level, detail)
  VALUES (p_tenant, p_site, p_shift, p_entity, p_entity_id, p_code, v_level,
          CASE WHEN v_key IS NULL THEN p_detail
               ELSE p_detail || jsonb_build_object('subject', v_key, 'times', 1) END)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- The carry warning names the attendant by id, so it is one alert per person.
CREATE OR REPLACE FUNCTION trg_shortage_carry_warn() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v_owed numeric; v_max numeric; v_name text;
BEGIN
  SELECT max_shortage_carry INTO v_max FROM tenant_policy WHERE tenant_id = NEW.tenant_id;
  IF COALESCE(v_max, 0) <= 0 THEN
    RETURN NEW;
  END IF;
  SELECT b.outstanding, b.full_name INTO v_owed, v_name
    FROM v_staff_shortage_balance b WHERE b.staff_id = NEW.attendant_id;
  IF COALESCE(v_owed, 0) > v_max THEN
    PERFORM fn_raise_flag(NEW.tenant_id, NEW.site_id, NEW.shift_id, 'nozzle_assignment', NEW.id::text,
                          'SHORTAGE_CARRY_EXCEEDED', 'CRITICAL',
                          jsonb_build_object('attendant', v_name, 'attendant_id', NEW.attendant_id,
                                             'owes', v_owed, 'limit', v_max));
  END IF;
  RETURN NEW;
END $$;
