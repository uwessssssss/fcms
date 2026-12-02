#!/usr/bin/env bash
# =============================================================================
# FCMS v2 -- test/concurrent_stock.sh
#
# Two loads from one tank at the same moment cannot take it below zero (950).
# Two live sessions each load all but 100 L of the depot tank. Each runs the
# stock check at once (SET CONSTRAINTS ... IMMEDIATE) instead of at commit, so
# the two checks overlap deterministically: the first holds the tank while it
# pauses. Without the lock the second saw the stock without the first and both
# passed. Now exactly one is refused, and the tank never reads below zero.
# The ledger is append-only, so the load that wins stays: run this LAST.
# Usage: PGDATABASE=<seeded db> bash db/test/concurrent_stock.sh
# =============================================================================
set -u
DB="${PGDATABASE:-fcms_check}"
TANK=0d000000-0000-4000-8000-00000000d001
SET="SELECT set_config('app.tenant_id','0a000000-0000-4000-8000-000000000001',false),
            set_config('app.staff_id','10000000-0000-4000-8000-000000000001',false) \\g /dev/null"
q() { printf '%s\n%s\n' "$SET" "$1;" | psql -d "$DB" -X -At -v ON_ERROR_STOP=1 -f -; }
STOCK=$(q "SELECT round(fn_book_stock('$TANK'), 3)" | tail -1)
TAKE=$(python3 -c "print(round($STOCK - 100, 3))")
TAG="CONC-$$"

load() {   # $1 = which session, $2 = seconds to hold the checked lock
  psql -d "$DB" -X -v ON_ERROR_STOP=1 -q <<SQL
$SET
BEGIN;
WITH bs AS (
  INSERT INTO bulk_sale (tenant_id, site_id, tank_id, product_id, customer_id, invoice_no, truck_reg,
                         litres, metered_litres, basis, unit_price, amount, unit_cost, payment_terms, recorded_by)
  SELECT t.tenant_id, t.site_id, t.id, t.product_id, (SELECT id FROM credit_customer WHERE code = 'WHL-01'),
         '$TAG-$1', 'UBA 00$1A', $TAKE, $TAKE, 'METER', 1, $TAKE, 1, 'CASH', '10000000-0000-4000-8000-000000000001'
    FROM tank t WHERE t.id = '$TANK' RETURNING *)
INSERT INTO fuel_movement (tenant_id, site_id, tank_id, product_id, kind, litres, signed_litres, unit_cost,
                           bulk_sale_id, occurred_at, recorded_by)
SELECT tenant_id, site_id, tank_id, product_id, 'BULK_OUT', litres, -litres, 1, id, now(), recorded_by FROM bs;
SET CONSTRAINTS fuel_stock_stays_positive IMMEDIATE;
SELECT pg_sleep($2);
COMMIT;
SQL
}

load 1 3 > /tmp/conc_1.txt 2>&1 & P1=$!
sleep 1
load 2 0 > /tmp/conc_2.txt 2>&1 & P2=$!
wait $P1; R1=$?; wait $P2; R2=$?

AFTER=$(q "SELECT round(fn_book_stock('$TANK'), 3)" | tail -1)
REFUSED=$(grep -l "FUEL_STOCK_NEGATIVE" /tmp/conc_1.txt /tmp/conc_2.txt 2>/dev/null | wc -l)

if [ "$REFUSED" -ne 1 ] || python3 -c "import sys; sys.exit(0 if $AFTER < 0 else 1)"; then
  echo "FAIL concurrent stock: $REFUSED of 2 loads refused; the tank went from $STOCK to $AFTER L (sessions exited $R1, $R2)"
  cat /tmp/conc_1.txt /tmp/conc_2.txt | grep -v "^$" | head -6
  exit 1
fi
echo "ok  two loads of $TAKE L from a tank holding $STOCK L at once: one refused, the tank stays at $AFTER L"
