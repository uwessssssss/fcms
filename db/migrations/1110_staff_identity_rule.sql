-- =============================================================================
-- 1110  Changing who someone is follows the appointment rule
--       (audit of 16 Dec 2026, item 2).
--
-- The rule (280/290) watched only role and is_active, so one manager could
-- change the other manager's employee number -- their sign-in code -- or
-- their name or phone through PUT /api/admin/staff/{id}, lock them out, and
-- remove the person who reviews their shifts. Employee number, name and
-- phone now need the same thing a role change needs: someone who could have
-- appointed the person. A manager still corrects an attendant's or
-- supervisor's details; head office still corrects a manager's.
-- =============================================================================
CREATE OR REPLACE FUNCTION trg_staff_appointment_rule() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_actor uuid := NULLIF(current_setting('app.staff_id', true), '')::uuid;
  v_name  text;
BEGIN
  IF v_actor IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT full_name INTO v_name FROM staff WHERE id = v_actor;

  -- Who they are: number, name, phone (1110).
  IF TG_OP = 'UPDATE'
     AND (OLD.employee_no IS DISTINCT FROM NEW.employee_no
          OR OLD.full_name IS DISTINCT FROM NEW.full_name
          OR OLD.phone     IS DISTINCT FROM NEW.phone)
     AND NOT fn_may_create_staff(v_actor, OLD.role) THEN
    RAISE EXCEPTION
      'MAY_NOT_CHANGE_IDENTITY: % cannot change the employee number, name or '
      'phone of a %. Only someone who could have appointed them may -- the '
      'employee number is how they sign in.',
      COALESCE(v_name, 'this account'), lower(OLD.role::text)
      USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'UPDATE'
     AND OLD.role IS NOT DISTINCT FROM NEW.role
     AND OLD.is_active IS NOT DISTINCT FROM NEW.is_active THEN
    RETURN NEW;
  END IF;

  -- Active status changed, role did not.
  IF TG_OP = 'UPDATE' AND OLD.role IS NOT DISTINCT FROM NEW.role THEN
    IF NOT fn_may_create_staff(v_actor, OLD.role) THEN
      RAISE EXCEPTION
        'MAY_NOT_CHANGE_STATUS: % cannot switch a % on or off. Only someone who '
        'could have appointed them may -- otherwise a manager could switch off '
        'the other manager and remove their reviewer.',
        COALESCE(v_name, 'this account'), lower(OLD.role::text)
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NOT fn_may_create_staff(v_actor, NEW.role) THEN
    RAISE EXCEPTION
      'MAY_NOT_APPOINT: % cannot appoint a %. A manager cannot appoint another '
      'manager -- the second manager is who approves the first one''s shifts.',
      COALESCE(v_name, 'this account'), lower(NEW.role::text)
      USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'UPDATE' AND NOT fn_may_create_staff(v_actor, OLD.role) THEN
    RAISE EXCEPTION
      'MAY_NOT_CHANGE_ROLE: % cannot change the role of a %. Only someone who '
      'could have appointed them may move them -- otherwise a manager could '
      'demote the other manager and remove their own reviewer.',
      COALESCE(v_name, 'this account'), lower(OLD.role::text)
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS staff_appointment_rule ON staff;
CREATE TRIGGER staff_appointment_rule
  BEFORE INSERT OR UPDATE OF role, is_active, employee_no, full_name, phone ON staff
  FOR EACH ROW EXECUTE FUNCTION trg_staff_appointment_rule();
