-- =============================================================================
-- 1010  Opening balances: what a company brings with it on the day it starts.
--
-- A station that moves to FCMS already has fuel in its tanks, goods on its
-- shelves, customers who owe it and suppliers it owes. Until now there was no
-- way to say so: fuel and shop openings could only be written in SQL, and the
-- shop screen recorded "opening stock" as a PURCHASE -- a payable to nobody
-- (Cr 2010) instead of the owner's equity (Cr 3000).
--
--   fuel      fn_record_opening_fuel   an OPENING_BALANCE movement, at cost,
--                                      on a tank with no history yet
--   shop      fn_record_opening_item   the same for an item at a site
--   accounts  opening_balance          one live row per customer, and per
--                                      supplier and site; voidable, never edited
--
-- Customer:  Dr 1100 (customer) / Cr 3000.  Paid ahead: the reverse.
-- Supplier:  Dr 3000 / Cr 2000 (supplier).  Paid ahead: the reverse.
--
-- What a customer was charged and what they paid used to be written out again
-- in six places. An opening balance added to five of them would have made two
-- screens disagree, so all six now read v_customer_charge and
-- v_customer_receipt. Cash and bank openings stay in the accounting package:
-- FCMS counts money taken from the first shift on.
-- =============================================================================

-- The last moment of a business day at a site: an opening dated "as at the
-- 31st" sits at the end of the 31st by that site's own clock and day start.
CREATE OR REPLACE FUNCTION fn_business_day_end(p_site uuid, p_day date)
RETURNS timestamptz LANGUAGE sql STABLE AS $$
  SELECT (((p_day + 1) + s.day_starts_at) AT TIME ZONE s.timezone) - interval '1 second'
    FROM site s WHERE s.id = p_site
$$;

CREATE TABLE opening_balance (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  kind          text NOT NULL CHECK (kind IN ('CUSTOMER', 'SUPPLIER')),
  customer_id   uuid REFERENCES credit_customer(id),
  supplier_id   uuid REFERENCES supplier(id),
  site_id       uuid NOT NULL REFERENCES site(id),
  as_of         date NOT NULL,
  effective_at  timestamptz NOT NULL,
  -- Signed: positive is owed (to us by a customer, by us to a supplier);
  -- negative is paid ahead.
  amount        numeric(16,2) NOT NULL CHECK (amount <> 0),
  reference     text NOT NULL CHECK (length(trim(reference)) > 0),
  recorded_by   uuid NOT NULL REFERENCES staff(id),
  recorded_at   timestamptz NOT NULL DEFAULT now(),
  voided_at     timestamptz,
  voided_by     uuid REFERENCES staff(id),
  void_reason   text,
  CHECK ((kind = 'CUSTOMER') = (customer_id IS NOT NULL)),
  CHECK ((kind = 'SUPPLIER') = (supplier_id IS NOT NULL)),
  CHECK ((voided_at IS NULL) = (voided_by IS NULL) AND (voided_at IS NULL) = (void_reason IS NULL))
);
CREATE UNIQUE INDEX opening_balance_one_per_customer ON opening_balance (customer_id)
  WHERE kind = 'CUSTOMER' AND voided_at IS NULL;
CREATE UNIQUE INDEX opening_balance_one_per_supplier ON opening_balance (supplier_id, site_id)
  WHERE kind = 'SUPPLIER' AND voided_at IS NULL;
SELECT fn_apply_tenant_rls('public', 'opening_balance');
DO $$ BEGIN PERFORM fn_require_operator_author('opening_balance', 'recorded_by'); END $$;
GRANT SELECT, INSERT ON opening_balance TO fcms_app;
GRANT UPDATE (voided_at, voided_by, void_reason) ON opening_balance TO fcms_app;
GRANT SELECT ON opening_balance TO fcms_ledger, fcms_readonly;

-- Never edited: the only change is a void, once, with a reason.
CREATE OR REPLACE FUNCTION trg_opening_balance_void_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'OPENING_ALREADY_VOID: this opening balance was voided already' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.kind, NEW.customer_id, NEW.supplier_id, NEW.site_id, NEW.as_of,
      NEW.effective_at, NEW.amount, NEW.reference, NEW.recorded_by, NEW.recorded_at)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.kind, OLD.customer_id, OLD.supplier_id, OLD.site_id, OLD.as_of,
      OLD.effective_at, OLD.amount, OLD.reference, OLD.recorded_by, OLD.recorded_at) THEN
    RAISE EXCEPTION 'OPENING_IS_FIXED: an opening balance is voided and recorded again, never edited'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER opening_balance_void_only BEFORE UPDATE ON opening_balance
  FOR EACH ROW EXECUTE FUNCTION trg_opening_balance_void_only();
CREATE TRIGGER opening_balance_no_delete BEFORE DELETE ON opening_balance
  FOR EACH ROW EXECUTE FUNCTION trg_opening_balance_void_only();

-- ---------------------------------------------------------------------------
-- The books.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_gl_post_opening_balance(p_id uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE o opening_balance%ROWTYPE; v_name text; v_lines jsonb;
BEGIN
  SELECT * INTO o FROM opening_balance WHERE id = p_id;
  IF o.kind = 'CUSTOMER' THEN
    SELECT name INTO v_name FROM credit_customer WHERE id = o.customer_id;
    v_lines := jsonb_build_array(
      jsonb_build_object('code', '1100', 'amount', o.amount, 'customer_id', o.customer_id, 'memo', o.reference),
      jsonb_build_object('code', '3000', 'amount', -o.amount, 'memo', 'Opening balance, ' || v_name));
  ELSE
    SELECT name INTO v_name FROM supplier WHERE id = o.supplier_id;
    v_lines := jsonb_build_array(
      jsonb_build_object('code', '2000', 'amount', -o.amount, 'supplier_id', o.supplier_id, 'memo', o.reference),
      jsonb_build_object('code', '3000', 'amount', o.amount, 'memo', 'Opening balance, ' || v_name));
  END IF;
  RETURN fn_gl_post(o.tenant_id, o.site_id, 'opening_balance', p_id::text, o.effective_at,
    'Opening balance, ' || v_name || ', as at ' || o.as_of, v_lines, o.recorded_by);
END $$;

-- A void is reversed ON THE SAME DATE as the opening, not on the day of the
-- void: the opening never happened, so the books as at any date agree with
-- the accounts, which drop a voided opening for every date.
CREATE OR REPLACE FUNCTION trg_gl_void_opening_balance() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE j gl_journal%ROWTYPE;
BEGIN
  IF OLD.voided_at IS NULL AND NEW.voided_at IS NOT NULL THEN
    SELECT * INTO j FROM gl_journal
     WHERE tenant_id = NEW.tenant_id AND source = 'opening_balance' AND source_id = NEW.id::text AND reverses_id IS NULL;
    IF FOUND THEN
      PERFORM fn_gl_post(j.tenant_id, j.site_id, j.source, j.source_id, j.event_at,
        'Voided: ' || NEW.void_reason || ' -- ' || j.memo,
        (SELECT jsonb_agg(jsonb_build_object('code', a.code, 'amount', -l.amount, 'customer_id', l.customer_id,
                  'supplier_id', l.supplier_id, 'memo', l.memo))
           FROM gl_line l JOIN gl_account a ON a.id = l.account_id WHERE l.journal_id = j.id),
        NEW.voided_by, j.id);
    END IF;
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.trg_gl_post()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF    TG_TABLE_NAME = 'fuel_movement'     THEN PERFORM fn_gl_post_fuel_movement(NEW.id);
  ELSIF TG_TABLE_NAME = 'dry_movement'      THEN PERFORM fn_gl_post_dry_movement(NEW.id);
  ELSIF TG_TABLE_NAME = 'banking'           THEN PERFORM fn_gl_post_banking(NEW.id);
  ELSIF TG_TABLE_NAME = 'credit_payment'    THEN PERFORM fn_gl_post_credit_payment(NEW.id);
  ELSIF TG_TABLE_NAME = 'expense'           THEN PERFORM fn_gl_post_expense(NEW.id);
  ELSIF TG_TABLE_NAME = 'other_income'      THEN PERFORM fn_gl_post_other_income(NEW.id);
  ELSIF TG_TABLE_NAME = 'shortage_recovery' THEN PERFORM fn_gl_post_shortage_recovery(NEW.id);
  ELSIF TG_TABLE_NAME = 'supplier_invoice'  THEN PERFORM fn_gl_post_supplier_invoice(NEW.id);
  ELSIF TG_TABLE_NAME = 'supplier_payment'  THEN PERFORM fn_gl_post_supplier_payment(NEW.id);
  ELSIF TG_TABLE_NAME = 'bulk_sale'         THEN PERFORM fn_gl_post_bulk_sale(NEW.id);
  ELSIF TG_TABLE_NAME = 'money_transfer'    THEN PERFORM fn_gl_post_money_transfer(NEW.id);
  ELSIF TG_TABLE_NAME = 'opening_balance'   THEN PERFORM fn_gl_post_opening_balance(NEW.id);
  END IF;
  RETURN NULL;
END $function$;


ALTER FUNCTION fn_gl_post_opening_balance(uuid) OWNER TO fcms_ledger;
ALTER FUNCTION trg_gl_void_opening_balance() OWNER TO fcms_ledger;
REVOKE ALL ON FUNCTION fn_gl_post_opening_balance(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION trg_gl_void_opening_balance() FROM PUBLIC;
CREATE TRIGGER gl_post AFTER INSERT ON opening_balance FOR EACH ROW EXECUTE FUNCTION trg_gl_post();
CREATE TRIGGER gl_void AFTER UPDATE OF voided_at ON opening_balance FOR EACH ROW EXECUTE FUNCTION trg_gl_void_opening_balance();

-- ---------------------------------------------------------------------------
-- One definition of what a customer was charged and what they paid.
-- ---------------------------------------------------------------------------
CREATE VIEW v_customer_charge WITH (security_invoker = on) AS
  SELECT cs.id, cs.tenant_id, cs.site_id, cs.customer_id, cs.recorded_at AS at, cs.voucher_no AS reference,
         cs.amount, 'FORECOURT'::text AS origin
    FROM credit_sale cs WHERE cs.bulk_sale_id IS NULL
  UNION ALL
  SELECT bs.id, bs.tenant_id, bs.site_id, bs.customer_id, bs.loaded_at, bs.invoice_no, bs.amount, 'DEPOT'
    FROM bulk_sale bs WHERE bs.payment_terms = 'CREDIT'
  UNION ALL
  SELECT ob.id, ob.tenant_id, ob.site_id, ob.customer_id, ob.effective_at, ob.reference, ob.amount, 'OPENING'
    FROM opening_balance ob WHERE ob.kind = 'CUSTOMER' AND ob.voided_at IS NULL AND ob.amount > 0;

CREATE VIEW v_customer_receipt WITH (security_invoker = on) AS
  SELECT cp.id, cp.tenant_id, cp.customer_id, cp.received_at AS at, cp.amount, 'PAYMENT'::text AS origin
    FROM credit_payment cp
  UNION ALL
  SELECT ob.id, ob.tenant_id, ob.customer_id, ob.effective_at, -ob.amount, 'OPENING'
    FROM opening_balance ob WHERE ob.kind = 'CUSTOMER' AND ob.voided_at IS NULL AND ob.amount < 0;

CREATE OR REPLACE VIEW v_credit_sale_settlement WITH (security_invoker = on) AS
 WITH sales AS (
   SELECT c.*, sum(c.amount) OVER (PARTITION BY c.customer_id ORDER BY c.at, c.id
                                   ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS billed_through
     FROM v_customer_charge c
 ), receipts AS (
   SELECT customer_id, sum(amount) AS paid FROM v_customer_receipt GROUP BY customer_id
 )
 SELECT s.id AS credit_sale_id, s.tenant_id, s.site_id, s.customer_id, s.at AS recorded_at,
        s.reference AS voucher_no, s.amount,
        GREATEST(0::numeric, LEAST(s.amount, COALESCE(r.paid, 0::numeric) - (s.billed_through - s.amount))) AS settled,
        s.amount - GREATEST(0::numeric, LEAST(s.amount, COALESCE(r.paid, 0::numeric) - (s.billed_through - s.amount))) AS outstanding,
        fn_business_date(s.site_id, now()) - fn_business_date(s.site_id, s.at) AS age_days,
        s.origin AS source
   FROM sales s LEFT JOIN receipts r ON r.customer_id = s.customer_id;

CREATE OR REPLACE VIEW v_credit_ageing WITH (security_invoker = on) AS
 WITH billed AS (
   SELECT tenant_id, customer_id, sum(amount) AS billed, min(at) AS oldest
     FROM v_customer_charge GROUP BY tenant_id, customer_id
 ), paid AS (
   SELECT tenant_id, customer_id, sum(amount) AS paid FROM v_customer_receipt GROUP BY tenant_id, customer_id
 )
 SELECT c.id AS customer_id, c.tenant_id, c.code, c.name, c.credit_limit,
        COALESCE(b.billed, 0::numeric) AS billed,
        COALESCE(p.paid, 0::numeric) AS paid,
        COALESCE(b.billed, 0::numeric) - COALESCE(p.paid, 0::numeric) AS balance,
        c.credit_limit - (COALESCE(b.billed, 0::numeric) - COALESCE(p.paid, 0::numeric)) AS headroom,
        b.oldest AS oldest_invoice
   FROM credit_customer c
   LEFT JOIN billed b ON b.customer_id = c.id
   LEFT JOIN paid p ON p.customer_id = c.id;

CREATE OR REPLACE VIEW v_credit_ageing_buckets WITH (security_invoker = on) AS
 WITH paid_ahead AS (
   SELECT c_1.id AS customer_id,
          GREATEST(0::numeric,
                   COALESCE((SELECT sum(r.amount) FROM v_customer_receipt r WHERE r.customer_id = c_1.id), 0::numeric)
                 - COALESCE((SELECT sum(x.amount) FROM v_customer_charge x WHERE x.customer_id = c_1.id), 0::numeric)) AS amount
     FROM credit_customer c_1
 )
 SELECT c.id AS customer_id, c.tenant_id, c.code, c.name, c.credit_limit, c.payment_terms_days,
        COALESCE(sum(s.outstanding), 0::numeric) AS balance,
        COALESCE(sum(s.outstanding) FILTER (WHERE s.age_days <= 30), 0::numeric) AS current_30,
        COALESCE(sum(s.outstanding) FILTER (WHERE s.age_days >= 31 AND s.age_days <= 60), 0::numeric) AS days_31_60,
        COALESCE(sum(s.outstanding) FILTER (WHERE s.age_days >= 61 AND s.age_days <= 90), 0::numeric) AS days_61_90,
        COALESCE(sum(s.outstanding) FILTER (WHERE s.age_days > 90), 0::numeric) AS over_90,
        max(s.age_days) FILTER (WHERE s.outstanding > 0::numeric) AS oldest_days,
        COALESCE(sum(s.outstanding) FILTER (WHERE s.age_days > c.payment_terms_days), 0::numeric) AS past_terms,
        c.credit_limit - COALESCE(sum(s.outstanding), 0::numeric) + COALESCE(max(pa.amount), 0::numeric) AS headroom,
        c.is_active,
        COALESCE(max(pa.amount), 0::numeric) AS unapplied_credit
   FROM credit_customer c
   LEFT JOIN v_credit_sale_settlement s ON s.customer_id = c.id AND s.outstanding > 0::numeric
   LEFT JOIN paid_ahead pa ON pa.customer_id = c.id
  GROUP BY c.id, c.tenant_id, c.code, c.name, c.credit_limit, c.payment_terms_days, c.is_active;

CREATE OR REPLACE VIEW v_credit_statement WITH (security_invoker = on) AS
 SELECT customer_id, tenant_id, at, kind, reference, vehicle, litres, debit, credit,
        sum(debit - credit) OVER (PARTITION BY customer_id ORDER BY business_date, at, kind, reference) AS running_balance,
        link, business_date, site_clock, record_id
   FROM ( SELECT cs.customer_id, cs.tenant_id, cs.recorded_at AS at, 'FUEL'::text AS kind,
                 COALESCE(cs.voucher_no, 'no voucher'::text) AS reference, cv.plate_no AS vehicle, cs.litres,
                 cs.amount AS debit, 0::numeric AS credit,
                 '/shift-closure/reports?shift='::text || cs.shift_id AS link,
                 fn_business_date(cs.site_id, cs.recorded_at) AS business_date,
                 fn_site_clock(cs.site_id, cs.recorded_at) AS site_clock, cs.id AS record_id
            FROM credit_sale cs LEFT JOIN credit_vehicle cv ON cv.id = cs.vehicle_id
           WHERE cs.bulk_sale_id IS NULL
         UNION ALL
          SELECT bs.customer_id, bs.tenant_id, bs.loaded_at, 'DEPOT_LOAD'::text, bs.invoice_no, bs.truck_reg,
                 bs.litres, bs.amount, 0::numeric,
                 (('/depot?load='::text || bs.id) || '&from='::text) || fn_business_date(bs.site_id, bs.loaded_at),
                 fn_business_date(bs.site_id, bs.loaded_at), fn_site_clock(bs.site_id, bs.loaded_at), bs.id
            FROM bulk_sale bs WHERE bs.payment_terms = 'CREDIT'::text
         UNION ALL
          SELECT cp.customer_id, cp.tenant_id, cp.received_at, 'PAYMENT'::text, COALESCE(cp.reference, cp.method),
                 NULL::text, NULL::numeric, 0::numeric, cp.amount,
                 (('/credit-customers?customer='::text || cp.customer_id) || '&payment='::text) || cp.id,
                 fn_customer_business_date(cp.customer_id, cp.received_at),
                 fn_site_clock(fn_customer_site(cp.customer_id), cp.received_at), cp.id
            FROM credit_payment cp
         UNION ALL
          -- (1010) The balance brought forward, first on the statement.
          SELECT ob.customer_id, ob.tenant_id, ob.effective_at, 'OPENING'::text, ob.reference,
                 NULL::text, NULL::numeric, GREATEST(ob.amount, 0), GREATEST(-ob.amount, 0),
                 '/opening-balances?customer='::text || ob.customer_id,
                 ob.as_of, fn_site_clock(ob.site_id, ob.effective_at), ob.id
            FROM opening_balance ob WHERE ob.kind = 'CUSTOMER' AND ob.voided_at IS NULL) rows;

-- ---------------------------------------------------------------------------
-- Suppliers: the balance by supplier and site.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW v_supplier_balance WITH (security_invoker = on) AS
 WITH billed AS (
   SELECT supplier_id, site_id, sum(amount) AS billed, min(invoice_date) AS oldest,
          min(due_date) FILTER (WHERE due_date IS NOT NULL) AS earliest_due
     FROM (SELECT supplier_id, site_id, amount, invoice_date, due_date FROM supplier_invoice
           UNION ALL   -- (1010) owed at go-live
           SELECT supplier_id, site_id, amount, as_of, NULL::date FROM opening_balance
            WHERE kind = 'SUPPLIER' AND voided_at IS NULL AND amount > 0) i
    GROUP BY supplier_id, site_id
 ), paid AS (
   SELECT supplier_id, site_id, sum(amount) AS paid
     FROM (SELECT supplier_id, site_id, amount FROM supplier_payment
           UNION ALL   -- (1010) paid ahead at go-live
           SELECT supplier_id, site_id, -amount FROM opening_balance
            WHERE kind = 'SUPPLIER' AND voided_at IS NULL AND amount < 0) p
    GROUP BY supplier_id, site_id
 ), pair AS (
   SELECT COALESCE(b.supplier_id, p.supplier_id) AS supplier_id, COALESCE(b.site_id, p.site_id) AS site_id,
          b.billed, p.paid, b.oldest, b.earliest_due
     FROM billed b FULL JOIN paid p ON p.supplier_id = b.supplier_id AND p.site_id = b.site_id
 )
 SELECT s.id AS supplier_id, s.tenant_id, x.site_id, s.code, s.name,
        COALESCE(x.billed, 0::numeric) AS billed,
        COALESCE(x.paid, 0::numeric) AS paid,
        COALESCE(x.billed, 0::numeric) - COALESCE(x.paid, 0::numeric) AS balance,
        x.oldest AS oldest_invoice, x.earliest_due,
        x.earliest_due IS NOT NULL AND x.earliest_due < CURRENT_DATE AND COALESCE(x.billed, 0::numeric) > COALESCE(x.paid, 0::numeric) AS overdue
   FROM supplier s LEFT JOIN pair x ON x.supplier_id = s.id;

GRANT SELECT ON v_customer_charge, v_customer_receipt TO fcms_app, fcms_readonly, fcms_ledger;

CREATE OR REPLACE FUNCTION public.fn_customer_headroom(p_customer_id uuid)
 RETURNS TABLE(name text, headroom numeric, balance numeric)
 LANGUAGE plpgsql
AS $function$
DECLARE v_limit numeric; v_name text; v_owed numeric; v_ahead numeric;
BEGIN
  SELECT c.name, c.credit_limit INTO v_name, v_limit
    FROM credit_customer c WHERE c.id = p_customer_id
     FOR UPDATE;
  IF v_name IS NULL THEN
    RAISE EXCEPTION 'CUSTOMER_NOT_FOUND: no credit customer with that id'
      USING ERRCODE = 'no_data_found';
  END IF;
  SELECT COALESCE(SUM(s.outstanding), 0) INTO v_owed
    FROM v_credit_sale_settlement s WHERE s.customer_id = p_customer_id;
  SELECT amount INTO v_ahead FROM (
    SELECT GREATEST(0,
      COALESCE((SELECT SUM(amount) FROM v_customer_receipt WHERE customer_id = p_customer_id), 0)
    - COALESCE((SELECT SUM(amount) FROM v_customer_charge  WHERE customer_id = p_customer_id), 0)) AS amount) x;
  -- balance is NET here -- negative when the customer is in credit -- so the
  -- flag and the screen say what the account actually stands at.
  RETURN QUERY SELECT v_name, v_limit - v_owed + v_ahead, v_owed - v_ahead;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_ar_reconciliation(p_as_of date)
 RETURNS TABLE(customer_id uuid, code text, name text, credit_limit numeric, billed numeric, paid numeric, subledger numeric, ledger numeric, difference numeric, in_open_shifts numeric, current_0_30 numeric, days_31_60 numeric, days_61_90 numeric, over_90 numeric, last_payment date, oldest_unpaid date)
 LANGUAGE sql
 STABLE
AS $function$
  -- (910) Everything is taken as at the end of p_as_of by the day of its own site,
  -- as the ledger is (posting_date <= p_as_of); the cut used to be midnight
  -- in one timezone for every site.
  -- A credit sale reaches the books when its shift is declared: until then it
  -- is on the account of the customer but not in the ledger -- a timing
  -- difference, shown on its own (in_open_shifts), never mixed in.
  WITH pending AS (
    SELECT cs.customer_id, SUM(cs.amount) AS amount FROM credit_sale cs JOIN shift sh ON sh.id = cs.shift_id
     WHERE fn_business_date(cs.site_id, cs.recorded_at) <= p_as_of AND sh.state IN ('OPEN', 'COUNTING') GROUP BY cs.customer_id),
  charges AS (
    SELECT cs.customer_id, cs.recorded_at AS at, cs.id, cs.amount,
           fn_business_date(cs.site_id, cs.recorded_at) AS day FROM credit_sale cs
      LEFT JOIN shift sh ON sh.id = cs.shift_id
     WHERE fn_business_date(cs.site_id, cs.recorded_at) <= p_as_of AND (sh.id IS NULL OR sh.state NOT IN ('OPEN', 'COUNTING'))
       AND cs.bulk_sale_id IS NULL      -- a depot load is billed once, below
    UNION ALL
    SELECT bs.customer_id, bs.loaded_at, bs.id, bs.amount,
           fn_business_date(bs.site_id, bs.loaded_at) FROM bulk_sale bs
     WHERE bs.payment_terms = 'CREDIT' AND fn_business_date(bs.site_id, bs.loaded_at) <= p_as_of
    UNION ALL
    -- (1010) An opening balance owed at go-live.
    SELECT ob.customer_id, ob.effective_at, ob.id, ob.amount, ob.as_of FROM opening_balance ob
     WHERE ob.kind = 'CUSTOMER' AND ob.voided_at IS NULL AND ob.amount > 0 AND ob.as_of <= p_as_of),
  paid AS (
    SELECT cp.customer_id, SUM(cp.amount) AS amount,
           max(fn_customer_business_date(cp.customer_id, cp.received_at)) AS last_day
      FROM (SELECT cp.customer_id, cp.amount, cp.received_at FROM credit_payment cp
            UNION ALL   -- (1010) paid ahead at go-live
            SELECT ob.customer_id, -ob.amount, ob.effective_at FROM opening_balance ob
             WHERE ob.kind = 'CUSTOMER' AND ob.voided_at IS NULL AND ob.amount < 0) cp
     WHERE fn_customer_business_date(cp.customer_id, cp.received_at) <= p_as_of
     GROUP BY cp.customer_id),
  fifo AS (
    SELECT c.*, SUM(c.amount) OVER (PARTITION BY c.customer_id ORDER BY c.at, c.id) AS through
      FROM charges c),
  open_items AS (
    SELECT f.customer_id, f.at, f.day,
           f.amount - GREATEST(0, LEAST(f.amount, COALESCE(p.amount, 0) - (f.through - f.amount))) AS outstanding
      FROM fifo f LEFT JOIN paid p ON p.customer_id = f.customer_id),
  gl AS (
    SELECT l.customer_id, SUM(l.amount) AS v
      FROM gl_line l JOIN gl_journal j ON j.id = l.journal_id JOIN gl_account a ON a.id = l.account_id
     WHERE a.code = '1100' AND j.posting_date <= p_as_of GROUP BY l.customer_id)
  SELECT cc.id, cc.code, cc.name, cc.credit_limit,
         COALESCE((SELECT SUM(amount) FROM charges c WHERE c.customer_id = cc.id), 0),
         COALESCE(p.amount, 0),
         COALESCE((SELECT SUM(amount) FROM charges c WHERE c.customer_id = cc.id), 0) - COALESCE(p.amount, 0),
         COALESCE(gl.v, 0),
         COALESCE(gl.v, 0)
           - (COALESCE((SELECT SUM(amount) FROM charges c WHERE c.customer_id = cc.id), 0) - COALESCE(p.amount, 0)),
         COALESCE((SELECT amount FROM pending pd WHERE pd.customer_id = cc.id), 0),
         COALESCE(SUM(o.outstanding) FILTER (WHERE p_as_of - o.day <= 30), 0),
         COALESCE(SUM(o.outstanding) FILTER (WHERE p_as_of - o.day BETWEEN 31 AND 60), 0),
         COALESCE(SUM(o.outstanding) FILTER (WHERE p_as_of - o.day BETWEEN 61 AND 90), 0),
         COALESCE(SUM(o.outstanding) FILTER (WHERE p_as_of - o.day > 90), 0),
         p.last_day,
         min(o.day) FILTER (WHERE o.outstanding > 0)
    FROM credit_customer cc
    LEFT JOIN paid p ON p.customer_id = cc.id
    LEFT JOIN gl ON gl.customer_id = cc.id
    LEFT JOIN open_items o ON o.customer_id = cc.id
   GROUP BY cc.id, cc.code, cc.name, cc.credit_limit, p.amount, p.last_day, gl.v
   ORDER BY cc.code
$function$;

CREATE OR REPLACE FUNCTION public.fn_gl_controls(p_as_of date)
 RETURNS TABLE(control text, detail text, ledger numeric, record numeric, difference numeric, unit text)
 LANGUAGE sql
 STABLE
AS $function$
  WITH cut AS (SELECT ((p_as_of + 1)::timestamp AT TIME ZONE 'Africa/Kampala') AS t),
  gl AS (
    SELECT a.code, l.*, j.posting_date FROM gl_line l
      JOIN gl_journal j ON j.id = l.journal_id JOIN gl_account a ON a.id = l.account_id
     WHERE j.posting_date <= p_as_of)
  -- 1. The books balance.
  SELECT 'Trial balance', 'debits less credits', COALESCE((SELECT SUM(amount) FROM gl), 0), 0::numeric,
         COALESCE((SELECT SUM(amount) FROM gl), 0), fn_tenant_currency()
  UNION ALL
  -- 2. Receivables: the control account against the customers' accounts.
  SELECT 'Receivables (1100)', 'against every customer''s account',
         (SELECT COALESCE(SUM(ledger), 0) FROM fn_ar_reconciliation(p_as_of)),
         (SELECT COALESCE(SUM(subledger), 0) FROM fn_ar_reconciliation(p_as_of)),
         (SELECT COALESCE(SUM(difference), 0) FROM fn_ar_reconciliation(p_as_of)), fn_tenant_currency()
  UNION ALL
  -- 3. Staff shortages: the control account against what is still owed.
  SELECT 'Staff shortages (1110)', 'against shortages less recoveries',
         COALESCE((SELECT SUM(amount) FROM gl WHERE code = '1110'), 0),
         COALESCE((SELECT SUM(ss.amount) FROM staff_shortage ss, cut WHERE ss.created_at < cut.t), 0)
       - COALESCE((SELECT SUM(sr.amount) FROM shortage_recovery sr, cut WHERE sr.recovered_at < cut.t), 0),
         COALESCE((SELECT SUM(amount) FROM gl WHERE code = '1110'), 0)
       - (COALESCE((SELECT SUM(ss.amount) FROM staff_shortage ss, cut WHERE ss.created_at < cut.t), 0)
        - COALESCE((SELECT SUM(sr.amount) FROM shortage_recovery sr, cut WHERE sr.recovered_at < cut.t), 0)), fn_tenant_currency()
  UNION ALL
  -- 4. Fuel stock: the ledger's litres in each tank against its last dip.
  SELECT 'Fuel stock (1200)', t.code || ' litres against the last dip',
         COALESCE((SELECT SUM(qty) FROM gl WHERE code = '1200' AND tank_id = t.id), 0),
         d.product_litres,
         COALESCE((SELECT SUM(qty) FROM gl WHERE code = '1200' AND tank_id = t.id), 0) - d.product_litres, 'L'
    FROM tank t
    CROSS JOIN LATERAL (SELECT dr.product_litres FROM dip_reading dr, cut
                         WHERE dr.tank_id = t.id AND dr.context = 'SHIFT_CLOSE' AND dr.captured_at < cut.t
                         ORDER BY dr.captured_at DESC LIMIT 1) d
  UNION ALL
  -- 5. Shop stock: items in the ledger against items on hand.
  SELECT 'Shop stock (1210)', s.code || ': items against stock on hand',
         COALESCE((SELECT SUM(qty) FROM gl WHERE code = '1210' AND site_id = s.id), 0),
         COALESCE((SELECT SUM(dm.signed_qty) FROM dry_movement dm, cut WHERE dm.site_id = s.id AND dm.occurred_at < cut.t), 0),
         COALESCE((SELECT SUM(qty) FROM gl WHERE code = '1210' AND site_id = s.id), 0)
       - COALESCE((SELECT SUM(dm.signed_qty) FROM dry_movement dm, cut WHERE dm.site_id = s.id AND dm.occurred_at < cut.t), 0),
         'items'
    FROM site s WHERE EXISTS (SELECT 1 FROM dry_movement dm WHERE dm.site_id = s.id)
  UNION ALL
  -- 6. Cash on hand: the ledger against cash taken, less banked and paid out.
  SELECT 'Cash on hand (1000)', s.code || ': cash taken less banked and paid out',
         COALESCE((SELECT SUM(amount) FROM gl WHERE code = '1000' AND site_id = s.id), 0),
         COALESCE((SELECT -SUM(mm.amount) FROM money_movement mm, cut
                    WHERE mm.site_id = s.id AND mm.settlement = 'CASH' AND mm.recorded_at < cut.t), 0)
         -- (890) A depot load paid in cash is cash taken, as a forecourt sale is.
       + COALESCE((SELECT SUM(bs.amount) FROM bulk_sale bs, cut
                    WHERE bs.site_id = s.id AND bs.payment_terms = 'CASH' AND bs.loaded_at < cut.t), 0)
       - COALESCE((SELECT SUM(b.amount) FROM banking b, cut WHERE b.site_id = s.id AND b.banked_at < cut.t), 0)
       - COALESCE((SELECT SUM(e.amount) FROM expense e, cut WHERE e.site_id = s.id AND e.paid_from = 'TILL_CASH'
                      AND e.recorded_at < cut.t), 0),
         NULL::numeric, fn_tenant_currency()
    FROM site s
  UNION ALL
  -- 7. Transfers between sites: nothing should be left in transit.
  SELECT 'Transfers in transit (2200)', 'should be nil across the company',
         COALESCE((SELECT SUM(amount) FROM gl WHERE code = '2200'), 0), 0::numeric,
         COALESCE((SELECT SUM(amount) FROM gl WHERE code = '2200'), 0), fn_tenant_currency()
  UNION ALL
  -- 8. Payables: the control account against invoices less payments, by supplier.
  SELECT 'Payables (2000)', su.name || ': invoices less payments',
         COALESCE((SELECT -SUM(amount) FROM gl WHERE code = '2000' AND supplier_id = su.id), 0),
         COALESCE((SELECT SUM(i.amount) FROM supplier_invoice i, cut WHERE i.supplier_id = su.id AND i.recorded_at < cut.t), 0)
       - COALESCE((SELECT SUM(p.amount) FROM supplier_payment p, cut WHERE p.supplier_id = su.id AND p.recorded_at < cut.t), 0)
         -- (1010) what was owed, or paid ahead, at go-live
       + COALESCE((SELECT SUM(ob.amount) FROM opening_balance ob
                    WHERE ob.kind = 'SUPPLIER' AND ob.supplier_id = su.id AND ob.voided_at IS NULL AND ob.as_of <= p_as_of), 0)
       + COALESCE((SELECT SUM(e.amount) FROM expense e, cut WHERE e.supplier_id = su.id AND e.paid_from = 'CREDIT'
                      AND e.recorded_at < cut.t), 0),
         NULL::numeric, fn_tenant_currency()
    FROM supplier su
   WHERE EXISTS (SELECT 1 FROM supplier_invoice i WHERE i.supplier_id = su.id)
      OR EXISTS (SELECT 1 FROM expense e WHERE e.supplier_id = su.id AND e.paid_from = 'CREDIT')
      OR EXISTS (SELECT 1 FROM opening_balance ob WHERE ob.kind = 'SUPPLIER' AND ob.supplier_id = su.id)
  UNION ALL
  -- 9. Received, not invoiced, by supplier: what was delivered (as loaded, at
  -- cost) against what their invoices have claimed.
  SELECT 'Received, not invoiced (2010)', su.name || ': delivered against invoiced',
         COALESCE((SELECT -SUM(amount) FROM gl WHERE code = '2010' AND supplier_id = su.id), 0),
         -- (810) at the supplier's price on the line: on a gain the movement
         -- carries the paid value spread over more litres.
         COALESCE((SELECT SUM(round(COALESCE(dl.loaded_litres, fm.litres) * COALESCE(dl.unit_cost, fm.unit_cost), 2))
                     FROM fuel_movement fm JOIN delivery_line dl ON dl.id = fm.delivery_line_id
                     JOIN delivery d ON d.id = dl.delivery_id, cut
                    WHERE fm.kind = 'DELIVERY_IN' AND d.supplier_id = su.id AND fm.occurred_at < cut.t), 0)
       - COALESCE((SELECT SUM(i.amount) FROM supplier_invoice i, cut WHERE i.supplier_id = su.id AND i.recorded_at < cut.t), 0),
         NULL::numeric, fn_tenant_currency()
    FROM supplier su
   WHERE EXISTS (SELECT 1 FROM delivery d WHERE d.supplier_id = su.id)
  UNION ALL
  -- 10. Shop purchases received with no supplier named, waiting for an invoice.
  SELECT 'Received, not invoiced (2010)', 'shop purchases, no supplier named',
         COALESCE((SELECT -SUM(amount) FROM gl WHERE code = '2010' AND supplier_id IS NULL), 0), NULL::numeric,
         NULL::numeric, fn_tenant_currency()
$function$;

-- ---------------------------------------------------------------------------
-- Recording. The rules for go-live live here, where the screens call; the
-- seeds and tests that write movements directly are not go-live.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_record_opening_balance(p_kind text, p_party uuid, p_site uuid, p_as_of date,
                                                     p_amount numeric, p_reference text)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_actor uuid := NULLIF(current_setting('app.staff_id', true), '')::uuid;
        v_site uuid; v_id uuid; v_first date;
BEGIN
  IF p_amount IS NULL OR p_amount = 0 THEN
    RAISE EXCEPTION 'OPENING_AMOUNT: enter the amount owed; a balance of nothing needs no opening' USING ERRCODE = 'check_violation';
  END IF;
  IF p_reference IS NULL OR length(trim(p_reference)) = 0 THEN
    RAISE EXCEPTION 'OPENING_REFERENCE: say where the figure comes from, such as the old system report or the statement' USING ERRCODE = 'check_violation';
  END IF;
  IF p_as_of IS NULL OR p_as_of > current_date THEN
    RAISE EXCEPTION 'OPENING_DATE: the date is the day before you start in FCMS, and cannot be in the future' USING ERRCODE = 'check_violation';
  END IF;
  IF p_kind = 'CUSTOMER' THEN
    v_site := fn_customer_site(p_party);
    IF v_site IS NULL THEN RAISE EXCEPTION 'CUSTOMER_NOT_FOUND: no such credit customer' USING ERRCODE = 'no_data_found'; END IF;
    SELECT min(d) INTO v_first FROM (
      SELECT fn_business_date(site_id, at) AS d FROM v_customer_charge WHERE customer_id = p_party AND origin <> 'OPENING'
      UNION ALL
      SELECT fn_customer_business_date(customer_id, at) FROM v_customer_receipt WHERE customer_id = p_party AND origin <> 'OPENING') x;
    INSERT INTO opening_balance (tenant_id, kind, customer_id, site_id, as_of, effective_at, amount, reference, recorded_by)
    SELECT c.tenant_id, 'CUSTOMER', c.id, v_site, p_as_of, fn_business_day_end(v_site, p_as_of), p_amount, trim(p_reference), v_actor
      FROM credit_customer c WHERE c.id = p_party
    RETURNING id INTO v_id;
  ELSIF p_kind = 'SUPPLIER' THEN
    IF p_site IS NULL OR NOT EXISTS (SELECT 1 FROM site WHERE id = p_site) THEN
      RAISE EXCEPTION 'OPENING_SITE: choose the site that owes this supplier' USING ERRCODE = 'check_violation';
    END IF;
    v_site := p_site;
    SELECT min(d) INTO v_first FROM (
      SELECT invoice_date AS d FROM supplier_invoice WHERE supplier_id = p_party AND site_id = p_site
      UNION ALL SELECT paid_on::date FROM supplier_payment WHERE supplier_id = p_party AND site_id = p_site) x;
    INSERT INTO opening_balance (tenant_id, kind, supplier_id, site_id, as_of, effective_at, amount, reference, recorded_by)
    SELECT s.tenant_id, 'SUPPLIER', s.id, p_site, p_as_of, fn_business_day_end(p_site, p_as_of), p_amount, trim(p_reference), v_actor
      FROM supplier s WHERE s.id = p_party
    RETURNING id INTO v_id;
  ELSE
    RAISE EXCEPTION 'OPENING_KIND: an opening balance is for a CUSTOMER or a SUPPLIER' USING ERRCODE = 'check_violation';
  END IF;
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'OPENING_PARTY: there is no such % in this company', lower(p_kind) USING ERRCODE = 'no_data_found';
  END IF;
  IF v_first IS NOT NULL AND v_first <= p_as_of THEN
    RAISE EXCEPTION 'OPENING_AFTER_ACTIVITY: this account already has entries from % on; the opening must be dated before them', v_first
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN v_id;
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'OPENING_EXISTS: this account already has an opening balance; void it first to record a different one'
    USING ERRCODE = 'unique_violation';
END $$;

CREATE OR REPLACE FUNCTION fn_void_opening_balance(p_id uuid, p_reason text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_actor uuid := NULLIF(current_setting('app.staff_id', true), '')::uuid;
BEGIN
  IF p_reason IS NULL OR length(trim(p_reason)) = 0 THEN
    RAISE EXCEPTION 'REASON_REQUIRED: say why the opening balance is wrong' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE opening_balance SET voided_at = now(), voided_by = v_actor, void_reason = trim(p_reason) WHERE id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'OPENING_NOT_FOUND: there is no such opening balance' USING ERRCODE = 'no_data_found';
  END IF;
END $$;

-- Fuel already in a tank on the first day, at what it cost.
CREATE OR REPLACE FUNCTION fn_record_opening_fuel(p_tank uuid, p_litres numeric, p_unit_cost numeric, p_as_of date)
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v_actor uuid := NULLIF(current_setting('app.staff_id', true), '')::uuid;
        t tank%ROWTYPE; v_id bigint;
BEGIN
  SELECT * INTO t FROM tank WHERE id = p_tank FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'TANK_NOT_FOUND: no such tank' USING ERRCODE = 'no_data_found'; END IF;
  IF p_litres IS NULL OR p_litres <= 0 THEN
    RAISE EXCEPTION 'OPENING_LITRES: enter the litres in the tank by the opening dip' USING ERRCODE = 'check_violation';
  END IF;
  IF p_unit_cost IS NULL OR p_unit_cost <= 0 THEN
    RAISE EXCEPTION 'OPENING_COST: enter what a litre cost; stock with no cost would value the tank at nothing' USING ERRCODE = 'check_violation';
  END IF;
  IF p_as_of IS NULL OR p_as_of > current_date THEN
    RAISE EXCEPTION 'OPENING_DATE: the date is the day before you start in FCMS, and cannot be in the future' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM fuel_movement WHERE tank_id = p_tank) THEN
    RAISE EXCEPTION 'TANK_HAS_HISTORY: tank % already has stock movements; correct it with a stock count, not an opening', t.code
      USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO fuel_movement (tenant_id, site_id, tank_id, product_id, kind, litres, signed_litres, unit_cost,
                             occurred_at, recorded_by)
  VALUES (t.tenant_id, t.site_id, t.id, t.product_id, 'OPENING_BALANCE', p_litres, p_litres, p_unit_cost,
          fn_business_day_end(t.site_id, p_as_of), v_actor)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- Goods on the shelf on the first day, at what they cost.
CREATE OR REPLACE FUNCTION fn_record_opening_item(p_site uuid, p_item uuid, p_qty numeric, p_unit_cost numeric, p_as_of date)
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v_actor uuid := NULLIF(current_setting('app.staff_id', true), '')::uuid;
        v_tenant uuid; v_name text; v_id bigint;
BEGIN
  SELECT tenant_id, name INTO v_tenant, v_name FROM dry_item WHERE id = p_item;
  IF NOT FOUND THEN RAISE EXCEPTION 'ITEM_NOT_FOUND: no such item' USING ERRCODE = 'no_data_found'; END IF;
  IF p_qty IS NULL OR p_qty <= 0 THEN
    RAISE EXCEPTION 'OPENING_QTY: enter how many are on the shelf' USING ERRCODE = 'check_violation';
  END IF;
  IF p_unit_cost IS NULL OR p_unit_cost <= 0 THEN
    RAISE EXCEPTION 'OPENING_COST: enter what one cost; stock with no cost would be valued at nothing' USING ERRCODE = 'check_violation';
  END IF;
  IF p_as_of IS NULL OR p_as_of > current_date THEN
    RAISE EXCEPTION 'OPENING_DATE: the date is the day before you start in FCMS, and cannot be in the future' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext(p_site::text || p_item::text));
  IF EXISTS (SELECT 1 FROM dry_movement WHERE item_id = p_item AND site_id = p_site) THEN
    RAISE EXCEPTION 'ITEM_HAS_HISTORY: % already has stock movements here; correct it with a stock count, not an opening', v_name
      USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO dry_movement (tenant_id, site_id, item_id, kind, qty, signed_qty, unit_cost, note, occurred_at, recorded_by)
  VALUES (v_tenant, p_site, p_item, 'OPENING_BALANCE', p_qty, p_qty, p_unit_cost, 'Opening stock',
          fn_business_day_end(p_site, p_as_of), v_actor)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

INSERT INTO role_permission (role, permission) VALUES
  ('HEAD_OFFICE', 'opening_balance.record'),
  ('ACCOUNTANT',  'opening_balance.record'),
  ('SYSTEM_ADMIN', 'opening_balance.record')
ON CONFLICT DO NOTHING;
