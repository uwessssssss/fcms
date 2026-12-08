#!/usr/bin/env bash
# =============================================================================
# Put the database back as it was at a backup, on this machine.
#
#   cd deploy && sudo bash restore.sh fcms-2026-12-08-0230.dump
#
# Everything entered after that backup is lost, so it asks first. The API is
# stopped while the database is replaced, and started again after. The
# current database is kept under a dated name until you drop it, so a restore
# made by mistake can be undone.
#
# On a NEW machine (the old one is gone), do not use this: copy the backup into
# deploy/backups, set FCMS_MODE=restore and FCMS_RESTORE_FROM=<file> in .env,
# and start it as usual (deploy/README.md).
# =============================================================================
set -euo pipefail
cd "$(dirname "$0")"
FILE="${1:?usage: restore.sh <backup file in deploy/backups>}"
FILE="$(basename "$FILE")"
[ -f "backups/$FILE" ] || { echo "No backups/$FILE. Backups here:"; ls -1t backups | head; exit 1; }

echo "This replaces the database with backups/$FILE."
echo "Anything entered after that backup will be gone (the current database is kept as fcms_before_restore_<date>)."
read -r -p "Type RESTORE to go on: " answer
[ "$answer" = "RESTORE" ] || { echo "Nothing changed."; exit 1; }

keep="fcms_before_restore_$(date +%Y%m%d_%H%M)"
docker compose stop api
docker compose exec -T db psql -U postgres -v ON_ERROR_STOP=1 -c "
  SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'fcms' AND pid <> pg_backend_pid();" >/dev/null
docker compose exec -T db psql -U postgres -v ON_ERROR_STOP=1 -c "ALTER DATABASE fcms RENAME TO $keep;"
docker compose exec -T db psql -U postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE fcms;"
docker compose exec -T db pg_restore --exit-on-error -U postgres -d fcms "/backups/$FILE"
docker compose exec -T db psql -U postgres -d fcms -At -c "
  SELECT 'restored: ' || (SELECT count(*) FROM shift) || ' shifts, the last on ' || coalesce((SELECT max(business_date)::text FROM shift), 'none');"
docker compose start api
echo "Done. The database before the restore is $keep; drop it when you are sure:"
echo "  docker compose exec db psql -U postgres -c 'DROP DATABASE $keep;'"
