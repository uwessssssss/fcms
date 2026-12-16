-- =============================================================================
-- 1090  The group view: one company per country, read together by the group.
--
-- A company keeps one currency, for one tax authority (URA, KRA, TRA, NRA,
-- DGI). A group of them -- Uganda, Kenya, Tanzania, South Sudan, Congo -- is
-- read together by its directors, each company's figures converted into the
-- group's reporting currency at rates the group enters, by month: the AVERAGE
-- rate for what happened in the month (sales, margin, result), the CLOSING
-- rate for what is held at its end (cash, debtors, stock, payables), as
-- group accounts do it (IAS 21).
--
-- Isolation is not loosened. Row security still keeps every company's rows to
-- itself; fcms_group, a NOLOGIN role that can only READ the ledger and the
-- sales tables, owns one function that returns TOTALS per company of the
-- caller's own group, never a row. Only the platform administrator puts a
-- company into a group, so no company can join itself to another's figures.
--
-- A month with no rate for a currency is returned unconverted with its rate
-- NULL: the screen says "no rate", and the group total leaves it out and says
-- so. Nothing is converted at a guessed rate, and nothing becomes 0.
--
-- Directors read it through head-office accounts: there is no Director user
-- (690). Head office reads the group and sets its rates; auditors read it.
-- =============================================================================

CREATE TABLE IF NOT EXISTS company_group (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name               text NOT NULL UNIQUE CHECK (btrim(name) <> ''),
  reporting_currency char(3) NOT NULL DEFAULT 'USD'
    CHECK (reporting_currency IN ('UGX','KES','TZS','RWF','BIF','SSP','CDF','USD')),
  created_at         timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE company_group IS
  'Companies read together by their directors (1090). Set by the platform administrator only.';

ALTER TABLE tenant ADD COLUMN IF NOT EXISTS group_id uuid REFERENCES company_group(id);

-- "1 USD = 3,700 UGX": units of the company's currency to one unit of the
-- group's reporting currency, as central banks quote it.
CREATE TABLE IF NOT EXISTS group_fx_rate (
  group_id      uuid NOT NULL REFERENCES company_group(id),
  currency      char(3) NOT NULL,
  month         date NOT NULL CHECK (month = date_trunc('month', month)::date),
  average_rate  numeric(18,6) NOT NULL CHECK (average_rate > 0),
  closing_rate  numeric(18,6) NOT NULL CHECK (closing_rate > 0),
  set_by        uuid NOT NULL REFERENCES staff(id),
  set_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, currency, month)
);
COMMENT ON TABLE group_fx_rate IS
  'Units of the currency per 1 unit of the group''s reporting currency, by month: average for the month''s flows, closing for its end balances.';

-- Neither table is the app's to read: only the functions below reach them.
REVOKE ALL ON company_group, group_fx_rate FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fcms_app') THEN
    EXECUTE 'REVOKE ALL ON company_group, group_fx_rate FROM fcms_app';
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fcms_group') THEN
    CREATE ROLE fcms_group NOLOGIN BYPASSRLS;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO fcms_group;
-- Read only, and only what the totals need.
GRANT SELECT ON tenant, staff, role_permission, site, gl_journal, gl_line, gl_account,
                metered_disposition, meter_event, shift, bulk_sale, company_group TO fcms_group;
GRANT SELECT, INSERT, UPDATE ON group_fx_rate TO fcms_group;
GRANT SELECT, INSERT ON company_group TO fcms_platform;
GRANT UPDATE (group_id) ON tenant TO fcms_platform;

INSERT INTO role_permission (role, permission) VALUES
  ('HEAD_OFFICE', 'group.view'),
  ('HEAD_OFFICE', 'group.rates'),
  ('AUDITOR',     'group.view')
ON CONFLICT DO NOTHING;

-- The caller's group, or a refusal that says why.
CREATE OR REPLACE FUNCTION fn_group_of_caller(p_permission text) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_actor uuid := NULLIF(current_setting('app.staff_id', true), '')::uuid;
  v_group uuid;
BEGIN
  IF v_actor IS NULL OR NOT EXISTS (
       SELECT 1 FROM staff s JOIN role_permission rp ON rp.role = s.role
        WHERE s.id = v_actor AND s.is_active AND rp.permission = p_permission) THEN
    RAISE EXCEPTION 'GROUP_NOT_ALLOWED: head office and auditors read the group view; only head office sets its rates.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT t.group_id INTO v_group FROM staff s JOIN tenant t ON t.id = s.tenant_id WHERE s.id = v_actor;
  IF v_group IS NULL THEN
    RAISE EXCEPTION 'NOT_IN_A_GROUP: this company is not in a group. The platform administrator puts companies into a group on Companies.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN v_group;
END $$;
ALTER FUNCTION fn_group_of_caller(text) OWNER TO fcms_group;

-- One row per company in the caller's group: totals for the month in the
-- company's own currency, and the rates to convert them (NULL: none entered).
CREATE OR REPLACE FUNCTION fn_group_report(p_month date)
RETURNS TABLE (
  tenant_id uuid, company text, country char(2), currency char(3), is_active boolean,
  reporting_currency char(3), average_rate numeric, closing_rate numeric,
  sales numeric, gross_margin numeric, stock_gain_loss numeric, net_result numeric,
  litres_sold numeric,
  cash_and_bank numeric, receivables numeric, fuel_stock numeric, fuel_stock_litres numeric, payables numeric
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_group uuid := fn_group_of_caller('group.view');
  v_from  date := date_trunc('month', p_month)::date;
  v_to    date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
BEGIN
  RETURN QUERY
  WITH co AS (
    SELECT t.id, t.name, t.country_code, t.base_currency, t.is_active, g.reporting_currency
      FROM tenant t JOIN company_group g ON g.id = t.group_id
     WHERE t.group_id = v_group
  ),
  led AS (   -- every ledger line of these companies up to the end of the month
    SELECT j.tenant_id, a.code, a.type, j.posting_date, l.amount, l.qty
      FROM gl_line l
      JOIN gl_journal j ON j.id = l.journal_id
      JOIN gl_account a ON a.id = l.account_id
     WHERE j.tenant_id IN (SELECT id FROM co) AND j.posting_date <= v_to
  ),
  totals AS (
    SELECT co.id,
      -- flows in the month (income is a credit: its sign is turned)
      -COALESCE(sum(led.amount) FILTER (WHERE led.posting_date >= v_from AND led.code IN ('4000','4010','4020','4090')), 0) AS sales,
      -COALESCE(sum(led.amount) FILTER (WHERE led.posting_date >= v_from AND led.code IN ('4000','4010','4020','4090','5000','5010')), 0) AS gross_margin,
      -COALESCE(sum(led.amount) FILTER (WHERE led.posting_date >= v_from AND led.code IN ('5100','5110','5120')), 0) AS stock_gain_loss,
      -COALESCE(sum(led.amount) FILTER (WHERE led.posting_date >= v_from AND led.type IN ('INCOME','EXPENSE')), 0) AS net_result,
      -- balances at the end of the month
      COALESCE(sum(led.amount) FILTER (WHERE led.code IN ('1000','1010','1020','1030','1040')), 0) AS cash_and_bank,
      COALESCE(sum(led.amount) FILTER (WHERE led.code = '1100'), 0) AS receivables,
      COALESCE(sum(led.amount) FILTER (WHERE led.code = '1200'), 0) AS fuel_stock,
      COALESCE(sum(led.qty)    FILTER (WHERE led.code = '1200'), 0) AS fuel_stock_litres,
      -COALESCE(sum(led.amount) FILTER (WHERE led.code IN ('2000','2010')), 0) AS payables
      FROM co LEFT JOIN led ON led.tenant_id = co.id
     GROUP BY co.id
  ),
  sold AS (  -- sold by business day, as the rest of FCMS counts it
    SELECT co.id,
      COALESCE((SELECT sum(md.litres) FROM metered_disposition md
                  JOIN meter_event me ON me.id = md.meter_event_id
                  JOIN shift sh ON sh.id = me.shift_id
                 WHERE sh.tenant_id = co.id AND md.kind = 'SALE'
                   AND sh.business_date BETWEEN v_from AND v_to), 0)
    + COALESCE((SELECT sum(bs.litres) FROM bulk_sale bs
                 WHERE bs.tenant_id = co.id
                   AND fn_business_date(bs.site_id, bs.loaded_at) BETWEEN v_from AND v_to), 0) AS litres_sold
      FROM co
  )
  SELECT co.id, co.name, co.country_code, co.base_currency, co.is_active, co.reporting_currency,
         CASE WHEN co.base_currency = co.reporting_currency THEN 1 ELSE r.average_rate END,
         CASE WHEN co.base_currency = co.reporting_currency THEN 1 ELSE r.closing_rate END,
         round(totals.sales, 2), round(totals.gross_margin, 2), round(totals.stock_gain_loss, 2), round(totals.net_result, 2),
         round(sold.litres_sold, 2),
         round(totals.cash_and_bank, 2), round(totals.receivables, 2), round(totals.fuel_stock, 2),
         round(totals.fuel_stock_litres, 2), round(totals.payables, 2)
    FROM co
    JOIN totals ON totals.id = co.id
    JOIN sold ON sold.id = co.id
    LEFT JOIN group_fx_rate r ON r.group_id = v_group AND r.currency = co.base_currency AND r.month = v_from
   ORDER BY co.name;
END $$;
ALTER FUNCTION fn_group_report(date) OWNER TO fcms_group;

-- A month's rates for one currency. Only a currency the group's companies keep,
-- and never the reporting currency itself (that is 1 by definition).
CREATE OR REPLACE FUNCTION fn_group_set_rate(p_currency char(3), p_month date, p_average numeric, p_closing numeric)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_group uuid := fn_group_of_caller('group.rates');
  v_actor uuid := NULLIF(current_setting('app.staff_id', true), '')::uuid;
  v_month date := date_trunc('month', p_month)::date;
BEGIN
  IF p_currency = (SELECT reporting_currency FROM company_group WHERE id = v_group) THEN
    RAISE EXCEPTION 'RATE_NOT_NEEDED: % is the group''s reporting currency; its rate is 1.', p_currency
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM tenant WHERE group_id = v_group AND base_currency = p_currency) THEN
    RAISE EXCEPTION 'RATE_NOT_NEEDED: no company in this group keeps %.', p_currency
      USING ERRCODE = 'check_violation';
  END IF;
  IF p_average IS NULL OR p_closing IS NULL OR p_average <= 0 OR p_closing <= 0 THEN
    RAISE EXCEPTION 'RATE_INVALID: give both rates for %, each above 0.', p_currency
      USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO group_fx_rate (group_id, currency, month, average_rate, closing_rate, set_by)
  VALUES (v_group, p_currency, v_month, p_average, p_closing, v_actor)
  ON CONFLICT (group_id, currency, month) DO UPDATE
     SET average_rate = EXCLUDED.average_rate, closing_rate = EXCLUDED.closing_rate,
         set_by = EXCLUDED.set_by, set_at = now();
END $$;
ALTER FUNCTION fn_group_set_rate(char, date, numeric, numeric) OWNER TO fcms_group;

-- Platform administrator: put a company into a group (made if new), or out of one.
CREATE OR REPLACE FUNCTION fn_platform_set_company_group(p_tenant uuid, p_group_name text, p_reporting_currency char(3))
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_group uuid;
BEGIN
  PERFORM fn_platform_assert_admin();
  IF NULLIF(btrim(COALESCE(p_group_name, '')), '') IS NULL THEN
    UPDATE tenant SET group_id = NULL WHERE id = p_tenant;
    RETURN NULL;
  END IF;
  SELECT id INTO v_group FROM company_group WHERE lower(name) = lower(btrim(p_group_name));
  IF v_group IS NULL THEN
    INSERT INTO company_group (name, reporting_currency)
    VALUES (btrim(p_group_name), COALESCE(p_reporting_currency, 'USD')) RETURNING id INTO v_group;
  END IF;
  UPDATE tenant SET group_id = v_group WHERE id = p_tenant;
  RETURN v_group;
END $$;
ALTER FUNCTION fn_platform_set_company_group(uuid, text, char) OWNER TO fcms_platform;

-- Platform administrator: every company's group, for the Companies screen.
CREATE OR REPLACE FUNCTION fn_platform_company_groups()
RETURNS TABLE (tenant_id uuid, group_name text, reporting_currency char(3))
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM fn_platform_assert_admin();
  RETURN QUERY SELECT t.id, g.name, g.reporting_currency
                 FROM tenant t JOIN company_group g ON g.id = t.group_id;
END $$;
ALTER FUNCTION fn_platform_company_groups() OWNER TO fcms_platform;

-- The caller's group's name, reporting currency and companies' currencies, for
-- the screen; NULL when the caller's company is in no group.
CREATE OR REPLACE FUNCTION fn_group_summary()
RETURNS TABLE (group_name text, reporting_currency char(3), currencies text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_group uuid := fn_group_of_caller('group.view');
BEGIN
  RETURN QUERY SELECT g.name, g.reporting_currency,
                      ARRAY(SELECT DISTINCT t.base_currency::text FROM tenant t
                             WHERE t.group_id = g.id AND t.base_currency <> g.reporting_currency ORDER BY 1)
                 FROM company_group g WHERE g.id = v_group;
END $$;
ALTER FUNCTION fn_group_summary() OWNER TO fcms_group;

GRANT EXECUTE ON FUNCTION fn_platform_assert_admin() TO fcms_platform;
GRANT EXECUTE ON FUNCTION fn_business_date(uuid, timestamptz) TO fcms_group;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fcms_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION fn_group_report(date), fn_group_set_rate(char, date, numeric, numeric),
             fn_group_summary(), fn_platform_set_company_group(uuid, text, char),
             fn_platform_company_groups() TO fcms_app';
  END IF;
END $$;
