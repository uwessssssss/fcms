#!/usr/bin/env bash
# =============================================================================
# Replay a month of Kiboga DEPOT's workbook through FCMS, and reconcile.
#
#   tools/replay/run_depot.sh /path/to/KIBOGA_NOVEMBER_DEPOT_REPORT.xlsx 2026-11
#
# Same throwaway server and moved clock as run.sh. Writes
# tools/replay/out/depot-<month>.md. The workbook's figures stay on this machine
# (tools/replay/out is gitignored: it names real customers).
# =============================================================================
set -euo pipefail
BOOK="$1"; MONTH="$2"
HERE="$(cd "$(dirname "$0")" && pwd)"; REPO="$(cd "$HERE/../.." && pwd)"
PGBIN="${PGBIN:-$(ls -d /usr/lib/postgresql/16/bin 2>/dev/null || dirname "$(command -v pg_ctl)")}"
WORK="${SIM_WORK:-/tmp/fcms-replay-depot}"; PORT="${SIM_PORT:-5548}"
export SIMCLOCK_FILE="$WORK/clock.offset" SIM_PORT="$PORT" REPLAY_DB=fcms_replay_depot
AS=""; if [ "$(id -u)" = 0 ]; then AS="su postgres -c"; fi
run_pg() { if [ -n "$AS" ]; then $AS "$*"; else bash -c "$*"; fi; }
stop() { run_pg "'$PGBIN/pg_ctl' -D '$WORK/data' -m fast stop" >/dev/null 2>&1 || true; }
trap stop EXIT
mkdir -p "$HERE/out"
rm -rf "$WORK"; mkdir -p "$WORK"

echo "== a throwaway server, clock at the start of $MONTH"
gcc -shared -fPIC -O2 -o "$WORK/simclock.so" "$REPO/tools/sim/simclock.c" -ldl
python3 - "$SIMCLOCK_FILE" "$MONTH" <<'PY'
import datetime as dt, struct, sys, time
from zoneinfo import ZoneInfo
y, m = map(int, sys.argv[2].split("-"))
start = dt.datetime(y, m, 1, 3, tzinfo=ZoneInfo("Africa/Kampala")) - dt.timedelta(days=1)
open(sys.argv[1], "wb").write(struct.pack("<q", int((start.timestamp() - time.time()) * 1e6)))
PY
chmod -R a+rwX "$WORK"
run_pg "'$PGBIN/initdb' -D '$WORK/data' -U postgres -A trust >/dev/null"
run_pg "SIMCLOCK_FILE='$SIMCLOCK_FILE' LD_PRELOAD='$WORK/simclock.so' '$PGBIN/pg_ctl' -D '$WORK/data' \
        -o '-p $PORT -k $WORK -c timezone=Africa/Kampala' -l '$WORK/server.log' -w start" >/dev/null
export PGHOST=localhost PGPORT="$PORT" PGUSER=postgres; unset PGPASSWORD PGDATABASE
createdb fcms_replay_depot
( cd "$REPO/db" && PGDATABASE=fcms_replay_depot PGOPTIONS="-c client_min_messages=warning" ./migrate.sh 2>&1 | grep -v NOTICE | tail -1 )
psql -X -q -v ON_ERROR_STOP=1 -d fcms_replay_depot -f "$HERE/kiboga_depot_seed.sql" >/dev/null

echo "== replaying"
python3 "$HERE/replay_depot.py" "$BOOK" "$MONTH" "$HERE/out/depot-$MONTH.md"
echo "== wrote tools/replay/out/depot-$MONTH.md"
