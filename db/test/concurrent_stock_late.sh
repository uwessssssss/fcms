#!/usr/bin/env bash
# =============================================================================
# FCMS v2 -- test/concurrent_stock_late.sh   (1310; stress run of 23 Dec 2026)
#
# Two loads at once, where the one that STARTED first commits LAST.
#
# Eight loads sent at once by the stress run took a depot tank to -44,649 L:
# three of eight were accepted where one fitted. A movement is stamped with its
# transaction's start (now()), and the commit check read the stock "as of
# now()" -- its own start. A load that started before another but committed
# after it came BEFORE it in the ledger: the check found its own row, still
# positive, and never looked at the other's row after it, now negative.
#
# Session B begins, waits 2 s, then loads. Session A begins 1 s after B, loads
# and commits at once. B's movement is stamped earlier than A's, which is
# already in. Exactly one must be refused, and the tank never below zero.
# concurrent_stock.sh pauses session 1 BEFORE session 2 starts, so this order
# never happened there. Append-only, like that test: run it after it.
# Usage: PGDATABASE=<seeded db> bash db/test/concurrent_stock_late.sh
# =============================================================================
set -u
DB="${PGDATABASE:-fcms_check}"
TANK=0d000000-0000-4000-8000-00000000d001
SET="SELECT set_config('app.tenant_id','0a000000-0000-4000-8000-000000000001',false),
            set_config('app.staff_id','10000000-0000-4000-8000-0000000000d1',false) \\g /dev/null"
q() { printf '%s\n%s\n' "$SET" "$1;" | psql -d "$DB" -X -At -v ON_ERROR_STOP=1 -f -; }
STOCK=$(q "SELECT round(fn_book_stock('$TANK', 'infinity'), 3)" | tail -1)
TAKE=$(python3 -c "print(round($STOCK * 0.6, 3))")
TAG="LATE-$$"

load() {   # $1 = which session, $2 = seconds between BEGIN and the load
  psql -d "$DB" -X -v ON_ERROR_STOP=1 -q <<SQL
$SET
BEGIN;
SELECT pg_sleep($2);
WITH bs AS (
  INSERT INTO bulk_sale (tenant_id, site_id, tank_id, product_id, customer_id, invoice_no, truck_reg,
                         litres, metered_litres, basis, unit_price, amount, unit_cost, payment_terms, recorded_by)
  SELECT t.tenant_id, t.site_id, t.id, t.product_id, (SELECT id FROM credit_customer WHERE code = 'WHL-01'),
         '$TAG-$1', 'UBA 10$1A', $TAKE, $TAKE, 'METER', 1, $TAKE, 1, 'CASH', '10000000-0000-4000-8000-0000000000d1'
    FROM tank t WHERE t.id = '$TANK' RETURNING *)
INSERT INTO fuel_movement (tenant_id, site_id, tank_id, product_id, kind, litres, signed_litres, unit_cost,
                           bulk_sale_id, occurred_at, recorded_by)
SELECT tenant_id, site_id, tank_id, product_id, 'BULK_OUT', litres, -litres, 1, id, now(), recorded_by FROM bs;
COMMIT;
SQL
}

load B 2 > /tmp/late_B.txt 2>&1 & PB=$!      # starts first, loads last
sleep 1
load A 0 > /tmp/late_A.txt 2>&1 & PA=$!      # starts later, commits first
wait $PA; RA=$?; wait $PB; RB=$?

AFTER=$(q "SELECT round(fn_book_stock('$TANK', 'infinity'), 3)" | tail -1)
LOWEST=$(q "SELECT round(min(stock_after), 3) FROM fuel_stock_running WHERE tank_id = '$TANK'" | tail -1)
REFUSED=$(grep -l "FUEL_STOCK_NEGATIVE" /tmp/late_A.txt /tmp/late_B.txt 2>/dev/null | wc -l)

if [ "$REFUSED" -ne 1 ] || python3 -c "import sys; sys.exit(0 if min($AFTER, $LOWEST) < 0 else 1)"; then
  echo "FAIL late commit: $REFUSED of 2 loads refused; the tank went from $STOCK to $AFTER L, lowest point $LOWEST L (A exited $RA, B $RB)"
  cat /tmp/late_A.txt /tmp/late_B.txt | grep -v "^$" | head -6
  exit 1
fi
echo "ok  two loads of $TAKE L from $STOCK L, the earlier-started committing last: one refused, the tank at $AFTER L, never below zero"
