-- =============================================================================
-- FCMS v2 -- 1005_views_read_as_the_reader.sql
--
-- Two ways one company could read another's figures, found on 8 Dec 2026 while
-- adding opening balances:
--
-- 1. Every view ran with its OWNER's rights. The owner is the database owner,
--    which row security does not filter, so a view returned every company's
--    rows: as company A, v_credit_ageing listed company B's customers beside
--    A's own. A query that also named the company was safe; one that read a
--    view on its own was not. With security_invoker, a view filters as the
--    person reading it, exactly as the tables it reads do.
--
-- 2. fn_gl_controls_checked ran as fcms_ledger, which bypasses row security,
--    and summed the books of every company: a company with no ledger lines was
--    shown another's shop stock on its reconciliation. It reads nothing the
--    app may not read, so it runs as the caller.
--
-- db/test/security.sql attacks both, and fails on any view that reads with
-- its owner's rights -- including one a later migration adds.
-- =============================================================================

DO $$
DECLARE v record;
BEGIN
  FOR v IN SELECT c.relname
             FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relkind = 'v'
  LOOP
    EXECUTE format('ALTER VIEW %I SET (security_invoker = on)', v.relname);
  END LOOP;
END $$;

ALTER FUNCTION fn_gl_controls_checked(date) SECURITY INVOKER;
