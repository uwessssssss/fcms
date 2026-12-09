#!/usr/bin/env bash
# =============================================================================
# Export one company's records, and nobody else's.
#
#   cd deploy
#   sudo bash export-company.sh <company sign-in code>            # from the Companies screen
#   sudo bash export-company.sh astro-investments ./exports
#
# Writes <out>/<code>-<date>.tar.gz: one CSV per table, holding only that
# company's rows, plus MANIFEST.txt with each table's row count. Every company
# shares one database, so a restore rolls back every client; this is how one
# client gets their records -- when they leave (the draft agreement's clause
# 4.5), or to check something -- without touching anyone else's.
#
# Left out on purpose: password hashes (staff_credential), sign-in sessions
# (staff_session: addresses and devices) and the API's replay guard
# (idempotency_record). Nothing is changed in the database: every query is a
# read, in one read-only transaction, so the export is one consistent moment.
#
# Without Docker (a test, or a server run by hand): FCMS_PSQL="psql -d fcms".
# =============================================================================
set -euo pipefail
CODE="${1:?usage: export-company.sh <company sign-in code> [out dir]}"
OUT="${2:-./exports}"
PSQL="${FCMS_PSQL:-docker compose exec -T db psql -U postgres -d fcms}"
q() { $PSQL -X -At -v ON_ERROR_STOP=1 -c "$1"; }

case "$CODE" in (*[!a-z0-9-]*|'') echo "export: a sign-in code is lower-case letters, digits and hyphens" >&2; exit 2;; esac

TENANT="$(q "SELECT id FROM tenant WHERE sign_in_code = '$CODE'")"
[ -n "$TENANT" ] || { echo "export: no company has the sign-in code $CODE (Companies lists them)" >&2; exit 1; }
NAME="$(q "SELECT name FROM tenant WHERE id = '$TENANT'")"

STAMP="$(date +%Y-%m-%d)"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
DIR="$WORK/$CODE-$STAMP"; mkdir -p "$DIR"

# Every table with a company column, less what is never handed over.
TABLES="$(q "SELECT c.relname FROM pg_class c
              WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
                AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid
                             AND a.attname = 'tenant_id' AND NOT a.attisdropped)
                AND c.relname NOT IN ('staff_session', 'idempotency_record')
              ORDER BY 1")"

# One script, one read-only transaction: every file is the same moment.
SCRIPT="$WORK/export.sql"
{
  echo "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;"
  echo "\\copy (SELECT * FROM tenant WHERE id = '$TENANT') TO '$DIR/tenant.csv' WITH (FORMAT csv, HEADER)"
  for t in $TABLES; do
    echo "\\copy (SELECT * FROM $t WHERE tenant_id = '$TENANT') TO '$DIR/$t.csv' WITH (FORMAT csv, HEADER)"
  done
  # Two child tables carry no company column of their own.
  echo "\\copy (SELECT l.* FROM roster_template_line l JOIN roster_template r ON r.id = l.template_id WHERE r.tenant_id = '$TENANT') TO '$DIR/roster_template_line.csv' WITH (FORMAT csv, HEADER)"
  echo "\\copy (SELECT x.* FROM supplier_invoice_delivery x JOIN supplier_invoice i ON i.id = x.invoice_id WHERE i.tenant_id = '$TENANT') TO '$DIR/supplier_invoice_delivery.csv' WITH (FORMAT csv, HEADER)"
  # Row counts from the database, in the same moment (a CSV line count is
  # wrong wherever a cell holds a line break).
  {
    printf "\\copy (SELECT 'tenant.csv', count(*) FROM tenant WHERE id = '%s'" "$TENANT"
    for t in $TABLES; do printf " UNION ALL SELECT '%s.csv', count(*) FROM %s WHERE tenant_id = '%s'" "$t" "$t" "$TENANT"; done
    printf " UNION ALL SELECT 'roster_template_line.csv', count(*) FROM roster_template_line l JOIN roster_template r ON r.id = l.template_id WHERE r.tenant_id = '%s'" "$TENANT"
    printf " UNION ALL SELECT 'supplier_invoice_delivery.csv', count(*) FROM supplier_invoice_delivery x JOIN supplier_invoice i ON i.id = x.invoice_id WHERE i.tenant_id = '%s'" "$TENANT"
    printf " ORDER BY 1) TO '%s/.counts' WITH (FORMAT csv)\n" "$DIR"
  }
  echo "COMMIT;"
} > "$SCRIPT"

if [ -n "${FCMS_PSQL:-}" ]; then
  $PSQL -X -q -v ON_ERROR_STOP=1 -f "$SCRIPT" >/dev/null
else
  # \copy writes where psql runs: inside the container. Run it there, then
  # bring the files out.
  CID="$(docker compose ps -q db)"
  docker exec "$CID" mkdir -p "$DIR"
  docker cp "$SCRIPT" "$CID:$SCRIPT"
  docker exec "$CID" psql -U postgres -d fcms -X -q -v ON_ERROR_STOP=1 -f "$SCRIPT" >/dev/null
  docker cp "$CID:$DIR/." "$DIR/"
  docker exec "$CID" rm -rf "$WORK"
fi

{
  echo "FCMS export: $NAME ($CODE)"
  echo "Made: $(date -Iseconds), as one consistent moment"
  echo "Database: $(q "SELECT count(*) || ' migrations, the last ' || (SELECT filename FROM schema_migration ORDER BY applied_at DESC, filename DESC LIMIT 1) FROM schema_migration")"
  echo "Left out: password hashes, sign-in sessions, the API's replay guard."
  echo
  echo "file                                   rows"
  while IFS=, read -r f n; do printf '%-38s %8d\n' "$f" "$n"; done < "$DIR/.counts"
} > "$DIR/MANIFEST.txt"
rm -f "$DIR/.counts"

mkdir -p "$OUT"
tar -czf "$OUT/$CODE-$STAMP.tar.gz" -C "$WORK" "$CODE-$STAMP"
echo "export: $OUT/$CODE-$STAMP.tar.gz ($(ls "$DIR"/*.csv | wc -l) files; see MANIFEST.txt)"
