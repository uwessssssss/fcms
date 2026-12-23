#!/usr/bin/env bash
# =============================================================================
# FCMS v2 -- test/concurrent_dry.sh   (1310; stress run of 23 Dec 2026)
#
# Two sales of one shop item at the same moment cannot take it below zero.
# The dry stock check took no lock: two sales committing together each counted
# the stock without the other, and both passed. Session 1 runs its check at
# once and holds its transaction 3 s; session 2 sells 1 s later and commits.
# Exactly one is refused, and the item is never below zero.
# Append-only: run it after the other database tests.
# Usage: PGDATABASE=<seeded db> bash db/test/concurrent_dry.sh
# =============================================================================
set -u
DB="${PGDATABASE:-fcms_check}"
SITE=0b000000-0000-4000-8000-000000000001
ITEM=11000000-0000-4000-8000-000000000020      # WTR-500ML in the seeds
STAFF=10000000-0000-4000-8000-000000000002
SET="SELECT set_config('app.tenant_id','0a000000-0000-4000-8000-000000000001',false),
            set_config('app.staff_id','$STAFF',false) \\g /dev/null"
q() { printf '%s\n%s\n' "$SET" "$1;" | psql -d "$DB" -X -At -v ON_ERROR_STOP=1 -f -; }
HAND=$(q "SELECT fn_dry_on_hand('$ITEM', '$SITE', 'infinity')" | tail -1)
TAKE=$(python3 -c "import math; print(math.floor($HAND * 0.6))")
if ! python3 -c "import sys; sys.exit(0 if $TAKE > 0 else 1)"; then
  echo "FAIL concurrent dry stock: the item has $HAND on hand before the test -- run it on fresh seeds"; exit 1
fi

sell() {   # $1 = which session, $2 = seconds to hold after checking at once
  psql -d "$DB" -X -v ON_ERROR_STOP=1 -q <<SQL
$SET
BEGIN;
INSERT INTO dry_movement (tenant_id, site_id, item_id, kind, qty, signed_qty, unit_cost, unit_price, note, recorded_by)
VALUES ('0a000000-0000-4000-8000-000000000001', '$SITE', '$ITEM', 'SALE_OUT', $TAKE, -$TAKE, 1, 1, 'race $1', '$STAFF');
SET CONSTRAINTS dry_stock_stays_positive IMMEDIATE;
SELECT pg_sleep($2);
COMMIT;
SQL
}

sell 1 3 > /tmp/dry_1.txt 2>&1 & P1=$!
sleep 1
sell 2 0 > /tmp/dry_2.txt 2>&1 & P2=$!
wait $P1; R1=$?; wait $P2; R2=$?

AFTER=$(q "SELECT fn_dry_on_hand('$ITEM', '$SITE', 'infinity')" | tail -1)
REFUSED=$(grep -l "DRY_STOCK_NEGATIVE" /tmp/dry_1.txt /tmp/dry_2.txt 2>/dev/null | wc -l)

if [ "$REFUSED" -ne 1 ] || python3 -c "import sys; sys.exit(0 if $AFTER < 0 else 1)"; then
  echo "FAIL concurrent dry stock: $REFUSED of 2 sales refused; the item went from $HAND to $AFTER (sessions exited $R1, $R2)"
  cat /tmp/dry_1.txt /tmp/dry_2.txt | grep -v "^$" | head -6
  exit 1
fi
echo "ok  two sales of $TAKE from $HAND on hand at once: one refused, $AFTER left, never below zero"
