-- =============================================================================
-- 1080  A meter error names the nozzle a supervisor can see.
--
-- METER_IMPLAUSIBLE and METER_ROLLBACK named the nozzle by its internal id
-- ("nozzle 0f000000-..."), which no one at a pump can act on (audit, 15 Dec
-- 2026, probe p3). They now name its code, N1. fn_meter_delta as in 050,
-- re-issued whole; the changed lines are marked 1080.
-- =============================================================================
CREATE OR REPLACE FUNCTION fn_meter_delta(p_nozzle_id uuid, p_opening numeric, p_closing numeric, p_rolled boolean DEFAULT false, p_hours numeric DEFAULT NULL::numeric)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE
AS $$
DECLARE v_digits int; v_flow numeric; v_wrap numeric; v_delta numeric; v_max numeric; v_code text;
BEGIN
  SELECT integer_digits, max_flow_lpm, code INTO v_digits, v_flow, v_code
    FROM nozzle WHERE id = p_nozzle_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'UNKNOWN_NOZZLE: %', p_nozzle_id USING ERRCODE = 'no_data_found';
  END IF;

  IF p_closing >= p_opening THEN
    v_delta := p_closing - p_opening;
  ELSIF p_rolled THEN
    v_wrap  := power(10::numeric, v_digits);
    IF p_opening >= v_wrap THEN
      RAISE EXCEPTION
        'ROLLOVER_IMPOSSIBLE: opening % already exceeds the %-digit wrap point %',
        p_opening, v_digits, v_wrap USING ERRCODE = 'check_violation';
    END IF;
    v_delta := (v_wrap - p_opening) + p_closing;
  ELSE
    RAISE EXCEPTION
      'METER_ROLLBACK: nozzle % closed at % below its opening of %. Either the '
      'meter wrapped (tick the rollover box) or a reading is wrong.',
      v_code, p_closing, p_opening USING ERRCODE = 'check_violation';   -- (1080) its code, not its id
  END IF;

  IF p_hours IS NOT NULL AND p_hours > 0 THEN
    v_max := v_flow * 60 * p_hours * 1.15;   -- 15% headroom for clock skew
    IF v_delta > v_max THEN
      RAISE EXCEPTION
        'METER_IMPLAUSIBLE: nozzle % shows % L in %h; the pump cannot exceed ~% L',
        v_code, round(v_delta,2), round(p_hours,2), round(v_max,0)   -- (1080) its code, not its id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN round(v_delta, 3);
END $$;
