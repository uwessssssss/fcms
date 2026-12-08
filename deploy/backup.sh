#!/usr/bin/env bash
# =============================================================================
# FCMS nightly backup. Runs in its own container beside the database.
#
#   - a backup when it starts, then every day at BACKUP_AT (site time, default
#     02:30 -- after the night shift's close, before the day's opens);
#   - each is the whole fcms database (pg_dump, custom format: every shift,
#     ledger, journal, price and password hash), written under a temporary
#     name and kept only once pg_restore can read it back;
#   - kept BACKUP_KEEP_DAYS days (default 30), then deleted;
#   - in deploy/backups on this machine. A backup on the same disk as the
#     database is lost with it: copy that folder somewhere else every day
#     (GO-LIVE.md says how).
#
# Restore: deploy/restore.sh <file>, or FCMS_MODE=restore on a new machine.
# =============================================================================
set -uo pipefail
AT="${BACKUP_AT:-02:30}"
KEEP="${BACKUP_KEEP_DAYS:-30}"
DIR="${BACKUP_DIR:-/backups}"
mkdir -p "$DIR"

log() { echo "$(date '+%F %T') backup: $*"; }

backup() {
  local name="fcms-$(date +%F-%H%M).dump"
  local tmp="$DIR/.$name.partial"
  if ! pg_dump -Fc -d fcms -f "$tmp"; then
    log "FAILED: pg_dump did not finish; the last good backup stands"; rm -f "$tmp"; return 1
  fi
  # A backup nobody can read is not a backup: list it before keeping it.
  if ! pg_restore -l "$tmp" >/dev/null; then
    log "FAILED: $name does not read back; not kept"; rm -f "$tmp"; return 1
  fi
  mv "$tmp" "$DIR/$name"
  log "ok: $name, $(du -h "$DIR/$name" | cut -f1), $(pg_restore -l "$DIR/$name" | grep -c 'TABLE DATA') tables"
  find "$DIR" -maxdepth 1 -name 'fcms-*.dump' -mtime +"$KEEP" -print -delete | sed 's/^/  pruned: /'
}

until pg_isready -q -d fcms; do sleep 5; done
backup

while true; do
  now=$(date +%s)
  next=$(date -d "today $AT" +%s)
  [ "$next" -le "$now" ] && next=$(date -d "tomorrow $AT" +%s)
  log "next at $(date -d "@$next" '+%F %H:%M')"
  sleep $(( next - now ))
  backup
done
