-- =============================================================================
-- FCMS v2 -- 1280_shared_tank.sql   (Jawan, 22 Dec 2026)
--
-- One kerosene (IK) tank that a depot owns and a station beside it draws from
-- through its own pump. One tank, one book stock: every litre out, the
-- depot's loads and the station's nozzle sales alike, comes off the same
-- tank. What stops false alarms is WHERE it is judged:
--   * the station's close judges it (and needs its dip), against the
--     station's own previous close: by then the station's sales are recorded
--     and the depot's loads were recorded as they left;
--   * the depot's close still dips it, but does not judge it: when the depot
--     closes, the station's sales of its open shift are not recorded yet, and
--     every depot close would read them as a loss.
-- And the books split it: the stock is the depot's; what the station sells
-- from it moves to the station at cost through in transit (2200), so each
-- site's stock and profit are its own and the company's net to the same.
-- =============================================================================

ALTER TABLE tank ADD COLUMN IF NOT EXISTS shared_site_id uuid REFERENCES site(id);
ALTER TABLE tank DROP CONSTRAINT IF EXISTS tank_shared_with_another_site;
ALTER TABLE tank ADD CONSTRAINT tank_shared_with_another_site CHECK (shared_site_id IS NULL OR shared_site_id <> site_id);
COMMENT ON COLUMN tank.shared_site_id IS 'A second site that draws from this tank through its own nozzles (1280). The owner is site_id.';

-- A nozzle sits at its pump's site, on a tank of that site or one shared with it.
CREATE OR REPLACE FUNCTION trg_nozzle_site_matches() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM tank WHERE id = NEW.tank_id AND (site_id = NEW.site_id OR shared_site_id = NEW.site_id))
  OR (SELECT site_id FROM pump WHERE id = NEW.pump_id) IS DISTINCT FROM NEW.site_id THEN
    RAISE EXCEPTION 'NOZZLE_SITE_MISMATCH: nozzle %, tank and pump must be at the same site (or the tank shared with it)', NEW.code
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION fn_share_tank(p_tank uuid, p_site uuid, p_actor uuid)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF NOT fn_is_head_office(p_actor) THEN
    RAISE EXCEPTION 'HEAD_OFFICE_APPROVES: head office decides which tanks are shared.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_site IS NULL AND EXISTS (SELECT 1 FROM nozzle n JOIN tank t ON t.id = n.tank_id WHERE t.id = p_tank AND n.site_id <> t.site_id AND n.is_active) THEN
    RAISE EXCEPTION 'TANK_STILL_DRAWN: move the other site''s nozzles off this tank first.' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE tank SET shared_site_id = p_site WHERE id = p_tank;
END $$;

-- The judging: a shared tank is judged at the site that draws from it.
CREATE OR REPLACE FUNCTION fn_close_variance(p_tank_id uuid, p_actual numeric, p_at timestamptz, p_shift_id uuid)
RETURNS numeric LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_prev  dip_reading%ROWTYPE;
  v_prev_at timestamptz;
  v_prev_level numeric := 0;
  v_adj   numeric := 0;
  v_judge uuid;
BEGIN
  SELECT shared_site_id INTO v_judge FROM tank WHERE id = p_tank_id;
  IF v_judge IS NOT NULL THEN
    -- (1280) The owner's close records the dip and judges nothing.
    IF (SELECT site_id FROM shift WHERE id = p_shift_id) IS DISTINCT FROM v_judge THEN RETURN 0; END IF;
  END IF;
  SELECT d.* INTO v_prev FROM dip_reading d
   WHERE d.tank_id = p_tank_id AND d.context = 'SHIFT_CLOSE'
     AND d.shift_id IS DISTINCT FROM p_shift_id AND d.captured_at < p_at
     AND (v_judge IS NULL OR d.site_id = v_judge)
   ORDER BY d.captured_at DESC, d.id DESC LIMIT 1;
  IF FOUND THEN
    v_prev_at := GREATEST(v_prev.captured_at,
                          COALESCE((SELECT max(fm.occurred_at) FROM fuel_movement fm
                                     WHERE fm.shift_id = v_prev.shift_id AND fm.kind = 'METER_OUT'),
                                   v_prev.captured_at));
    v_prev_level := v_prev.product_litres - fn_book_stock(p_tank_id, v_prev_at);
    SELECT COALESCE(SUM(signed_litres), 0) INTO v_adj FROM fuel_movement
     WHERE tank_id = p_tank_id AND kind = 'STOCK_TAKE_ADJUST'
       AND occurred_at > v_prev_at AND occurred_at <= p_at;
  END IF;
  RETURN (p_actual - fn_book_stock(p_tank_id, p_at)) - v_prev_level + v_adj;
END $$;

-- The station's own journal costs what it sold from the shared tank, and
-- books its gain or loss there, as for its own tanks.
DO $$
DECLARE v_src text := pg_get_functiondef('fn_gl_post_shift(uuid)'::regprocedure);
BEGIN
  IF position('t.shared_site_id = s.site_id) LOOP' IN v_src) > 0 THEN RETURN; END IF;   -- already widened
  IF position('FROM tank t WHERE t.site_id = s.site_id LOOP' IN v_src) = 0 THEN
    RAISE EXCEPTION '1280: fn_gl_post_shift no longer has the tank loop this migration widens';
  END IF;
  EXECUTE replace(v_src, 'FROM tank t WHERE t.site_id = s.site_id LOOP',
                         'FROM tank t WHERE (t.site_id = s.site_id OR t.shared_site_id = s.site_id) LOOP');
END $$;

-- The split: what the station's close took out of the depot's tank moves to
-- the station at cost. The shift's own journal credited the station's stock
-- (1200) for it; this moves that credit to the depot, with in transit (2200)
-- between them.
CREATE OR REPLACE FUNCTION fn_gl_post_shared_tank_draw(p_shift uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r record; v_n int := 0; s shift%ROWTYPE;
BEGIN
  SELECT * INTO s FROM shift WHERE id = p_shift;
  FOR r IN
    SELECT l.tank_id, t.site_id AS owner, t.product_id, -SUM(l.amount) AS value, -SUM(COALESCE(l.qty, 0)) AS litres
      FROM gl_line l JOIN gl_journal j ON j.id = l.journal_id JOIN gl_account a ON a.id = l.account_id
      JOIN tank t ON t.id = l.tank_id
     WHERE j.source = 'shift' AND j.source_id = p_shift::text AND j.reverses_id IS NULL
       AND a.code = '1200' AND t.shared_site_id = s.site_id AND l.site_id = s.site_id
     GROUP BY l.tank_id, t.site_id, t.product_id
    HAVING SUM(l.amount) <> 0
  LOOP
    PERFORM fn_gl_post(s.tenant_id, s.site_id, 'shared_tank_draw', p_shift::text || ':' || r.tank_id::text, COALESCE(s.closed_at, now()),
      'Shared tank: ' || round(r.litres, 3) || ' L the station took from the depot''s tank, at cost',
      jsonb_build_array(
        jsonb_build_object('code', '1200', 'amount', r.value, 'qty', r.litres, 'site_id', s.site_id, 'tank_id', r.tank_id, 'product_id', r.product_id),
        jsonb_build_object('code', '2200', 'amount', -r.value, 'site_id', s.site_id, 'memo', 'Owed to the depot for its tank'),
        jsonb_build_object('code', '2200', 'amount', r.value, 'site_id', r.owner, 'memo', 'Owed by the station for its draw'),
        jsonb_build_object('code', '1200', 'amount', -r.value, 'qty', -r.litres, 'site_id', r.owner, 'tank_id', r.tank_id, 'product_id', r.product_id)),
      s.closed_by, NULL);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $$;
ALTER FUNCTION fn_gl_post_shared_tank_draw(uuid) OWNER TO fcms_ledger;

-- A voided shift takes its split back with it.
CREATE OR REPLACE FUNCTION fn_gl_reverse_shared_tank_draw(p_shift uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_j uuid; v_n int := 0;
BEGIN
  FOR v_j IN SELECT id FROM gl_journal j WHERE j.source = 'shared_tank_draw' AND j.source_id LIKE p_shift::text || ':%'
                AND j.reverses_id IS NULL AND NOT EXISTS (SELECT 1 FROM gl_journal r WHERE r.reverses_id = j.id) LOOP
    PERFORM fn_gl_reverse_internal(v_j, 'shift voided', NULL);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $$;
ALTER FUNCTION fn_gl_reverse_shared_tank_draw(uuid) OWNER TO fcms_ledger;

CREATE OR REPLACE FUNCTION trg_gl_shared_tank_draw() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM tank WHERE shared_site_id = NEW.site_id) THEN
    IF NEW.state = 'DECLARED' THEN PERFORM fn_gl_post_shared_tank_draw(NEW.id);
    ELSE PERFORM fn_gl_reverse_shared_tank_draw(NEW.id); END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS gl_shift_shared_tank ON shift;
-- Named after gl_shift so it fires after the shift's own journal.
CREATE TRIGGER gl_shift_shared_tank AFTER UPDATE OF state ON shift FOR EACH ROW
  WHEN ((NEW.state = 'DECLARED' AND OLD.state IS DISTINCT FROM 'DECLARED')
     OR (NEW.state = 'VOID' AND OLD.state IN ('DECLARED', 'APPROVED', 'POSTED'))) EXECUTE FUNCTION trg_gl_shared_tank_draw();
