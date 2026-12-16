#!/usr/bin/env bash
# =============================================================================
# Runs once, the first time the database container starts with an empty
# volume (the postgres image runs /docker-entrypoint-initdb.d/*.sh).
#
# FCMS_MODE decides what the database starts as:
#
#   demo        (the default) the simulated months from db/sim/fcms_sim.dump,
#               every operator on DEMO_PASSWORD with no forced change. Never
#               real data: on a shared demo anyone can sign in as anyone.
#
#   production  an empty database built by the migrations, and the company
#               installed once (fn_install_company, 1000): its head office, a
#               system administrator SYSADMIN and a head office user HO01, both
#               on FIRST_PASSWORD and asked to change it at first sign-in.
#               Everything else is set up from the screens (GO-LIVE.md).
#
#   restore     a fresh machine rebuilt from a backup (FCMS_RESTORE_FROM, a
#               file in deploy/backups): the database exactly as it was,
#               passwords included. For a server that died.
#
# In every mode: the roles the migrations expect, fcms_app with
# FCMS_APP_PASSWORD.
# =============================================================================
set -euo pipefail
: "${FCMS_APP_PASSWORD:?set FCMS_APP_PASSWORD}"
MODE="${FCMS_MODE:-demo}"
case "$MODE" in demo|production|restore) ;; *)
  echo "FCMS_MODE must be demo, production or restore (got '$MODE')" >&2; exit 1 ;;
esac
echo "fcms: setting up the database as: $MODE"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" -v app_pw="$FCMS_APP_PASSWORD" <<'SQL'
CREATE ROLE fcms_app LOGIN PASSWORD :'app_pw';
CREATE ROLE fcms_auth NOLOGIN BYPASSRLS;
CREATE ROLE fcms_readonly NOLOGIN;
CREATE ROLE fcms_platform NOLOGIN BYPASSRLS;
CREATE ROLE fcms_ledger NOLOGIN BYPASSRLS;   -- owns the books' posting functions (610)
CREATE ROLE fcms_group NOLOGIN BYPASSRLS;    -- owns the group view's read-only totals (1090)
CREATE DATABASE fcms;
SQL

# Every migration not yet applied. Over the local socket inside the container:
# while this script runs, PostgreSQL's setup server listens on nothing else,
# and migrate.sh would otherwise try localhost:5432.
migrate_up() {
  local dir="${FCMS_DB_DIR:-}"
  if [ -z "$dir" ]; then
    for d in /fcms/db "$(cd "$(dirname "$0")/../../db" 2>/dev/null && pwd)"; do
      [ -n "$d" ] && [ -f "$d/migrate.sh" ] && { dir="$d"; break; }
    done
  fi
  [ -n "$dir" ] || { echo "fcms: db/migrate.sh not found; set FCMS_DB_DIR" >&2; exit 1; }
  ( cd "$dir" && PGHOST="${PGHOST:-/var/run/postgresql}" PGUSER="$POSTGRES_USER" PGDATABASE=fcms bash ./migrate.sh up )
}

case "$MODE" in

demo)
  : "${DEMO_PASSWORD:?set DEMO_PASSWORD}"
  DUMP="${FCMS_DEMO_DUMP:-/fcms/fcms_sim.dump}"
  # With owners: SECURITY DEFINER functions belong to fcms_auth / fcms_platform,
  # and must stay theirs.
  pg_restore --exit-on-error --username "$POSTGRES_USER" -d fcms "$DUMP"
  # A dump made before the latest migrations is brought up to date, so the
  # demo always has every table the API expects.
  migrate_up
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" -d fcms -v pw="$DEMO_PASSWORD" <<'SQL'
CREATE EXTENSION IF NOT EXISTS pgcrypto;
-- bcrypt, cost 12, as the API's own --set-password makes them.
SELECT fn_set_password('ALL', crypt(:'pw', gen_salt('bf', 12))) AS operators;
UPDATE staff_credential SET must_change = FALSE;
SELECT 'demo ready: ' || count(*) || ' shifts, ' || min(business_date) || ' to ' || max(business_date)
  FROM shift;
SQL
  ;;

production)
  : "${COMPANY_NAME:?set COMPANY_NAME}"
  : "${HEAD_OFFICE_NAME:?set HEAD_OFFICE_NAME}"
  : "${ADMIN_NAME:?set ADMIN_NAME (the system administrator, SYSADMIN)}"
  : "${HEAD_OFFICE_PERSON:?set HEAD_OFFICE_PERSON (the first head office user, HO01)}"
  : "${FIRST_PASSWORD:?set FIRST_PASSWORD (changed at first sign-in)}"
  if [ "${#FIRST_PASSWORD}" -lt 8 ]; then echo "FIRST_PASSWORD needs at least 8 characters" >&2; exit 1; fi
  # The schema, every migration in order, as on any machine.
  migrate_up
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" -d fcms \
       -v company="$COMPANY_NAME" -v currency="${COMPANY_CURRENCY:-UGX}" \
       -v country="${COMPANY_COUNTRY:-UG}" -v tz="${COMPANY_TIMEZONE:-Africa/Kampala}" \
       -v ho="$HEAD_OFFICE_NAME" -v admin="$ADMIN_NAME" -v person="$HEAD_OFFICE_PERSON" \
       -v pw="$FIRST_PASSWORD" <<'SQL'
CREATE EXTENSION IF NOT EXISTS pgcrypto;
SELECT fn_install_company(:'company', :'currency', :'country', :'tz', :'ho', :'admin', :'person');
-- Both must choose their own password at first sign-in (fn_set_password sets
-- must_change).
SELECT fn_set_password('SYSADMIN', crypt(:'pw', gen_salt('bf', 12)))
     + fn_set_password('HO01', crypt(:'pw', gen_salt('bf', 12))) AS people;
SELECT 'production ready: ' || t.name || ', ' || t.base_currency
       || '. Sign in as SYSADMIN or HO01; then follow GO-LIVE.md.'
  FROM tenant t;
SQL
  ;;

restore)
  : "${FCMS_RESTORE_FROM:?set FCMS_RESTORE_FROM to a backup file name in deploy/backups}"
  FILE="$FCMS_RESTORE_FROM"; case "$FILE" in /*) ;; *) FILE="/backups/$FILE" ;; esac
  [ -f "$FILE" ] || { echo "no backup at $FILE" >&2; exit 1; }
  pg_restore --exit-on-error --username "$POSTGRES_USER" -d fcms "$FILE"
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" -d fcms -At <<'SQL'
SELECT 'restored: ' || (SELECT string_agg(name, ', ') FROM tenant) || '; '
       || (SELECT count(*) FROM shift) || ' shifts, the last on '
       || coalesce((SELECT max(business_date)::text FROM shift), 'none');
SQL
  ;;
esac
