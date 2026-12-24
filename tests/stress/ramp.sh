#!/usr/bin/env bash
# =============================================================================
# FCMS -- tests/stress/ramp.sh
#
# The whole stress run against a live API on a THROWAWAY demo database
# (it writes rubbish on purpose). Each phase prints its own verdict; the
# summary at the end is what the run is judged on.
#
#   API=http://localhost:5000 PW=<demo password> PGDATABASE=fcms \
#   PHASES="ramp mixed abuse books" bash tests/stress/ramp.sh
#
# ramp    read load at 10, 25, 50, 100, 200 people (STAGE_S seconds each):
#         where does a screen's p95 pass 1 s, where do errors start
# mixed   50 people reading while 24 write into one open shift and one depot
#         day; every write's answer checked against the database
# abuse   hostile values in every write field; 8 loads at once from one tank
# books   after all of it: running stock and cost at every movement, every
#         closed shift recomputed, and every exception in the API's log
# =============================================================================
set -uo pipefail
cd "$(dirname "$0")"
OUT="${OUT:-out}"; mkdir -p "$OUT"; export OUT
PHASES="${PHASES:-ramp mixed abuse books}"
STAGE_S="${STAGE_S:-40}"
API_LOG="${API_LOG:-/tmp/api.log}"
SUMMARY="$OUT/summary.txt"; : > "$SUMMARY"
say() { echo "$*" | tee -a "$SUMMARY"; }
LOAD=../load/load.mjs

# CPU and memory of the API and the database, every 2 s, for the whole run.
( while sleep 2; do
    printf '%s api %s db %s\n' "$(date +%s)" \
      "$(ps -C dotnet -o %cpu=,rss= | awk '{c+=$1; m+=$2} END {printf "%.0f%% %.0fMB", c, m/1024}')" \
      "$(ps -C postgres -o %cpu=,rss= | awk '{c+=$1; m+=$2} END {printf "%.0f%% %.0fMB", c, m/1024}')"
  done ) > "$OUT/resources.log" 2>/dev/null &
SAMPLER=$!
trap 'kill $SAMPLER 2>/dev/null' EXIT
peak() {  # peak API and database figures since a unix time
  awk -v t="$1" '$1 >= t { a=$3+0; am=$4+0; d=$6+0; dm=$7+0;
    if (a>A) A=a; if (am>AM) AM=am; if (d>D) D=d; if (dm>DM) DM=dm }
    END { printf "peak cpu: api %d%%, db %d%%; peak memory: api %d MB, db %d MB", A, D, AM, DM }' "$OUT/resources.log"
}
# Error-level entries only ("fail:"): warnings carry a stack trace per line
# and counted every refusal the database made.
errors_in_log() { local n; n=$(grep -c "^fail: " "$API_LOG" 2>/dev/null); echo "${n:-0}"; }
error_codes() {   # what the error-level entries were, most common first
  grep -A1 "^fail: " "$API_LOG" 2>/dev/null | grep -oE "Refused: [A-Z_]+|Unhandled exception|Exception: [^ ]+" | sort | uniq -c | sort -rn | head -6 | awk '{c=$1; $1=""; printf "%s x%d;", $0, c}'
}
# The books audit after a phase: the verdict line, and every rule that differs
# with what it found -- it checks depot loads and transfers too, not only shifts.
audit() {
  psql -X -q -f ../../tools/audit/shift_math.sql > "$OUT/audit_$1.txt" 2>&1
  say "   after $1: $(grep 'SHIFT MATH' "$OUT/audit_$1.txt" || echo 'audit did not run')"
  awk -F'|' 'NF>=5 && $4+0 > 0 && $1 ~ /^ *[A-Z][0-9]/ {gsub(/ +/," "); print "     rule"$1"("$2") differs "$4": "$5}' "$OUT/audit_$1.txt" | tee -a "$SUMMARY"
  awk '/^ *rule *\| *what/{f=1; next} f && /\|/ && !/^-/ {gsub(/ +/," "); print "       "$0}' "$OUT/audit_$1.txt" | head -10 | tee -a "$SUMMARY"
}

say "== FCMS stress run, $(date -u '+%Y-%m-%d %H:%M UTC'), $(nproc) CPU cores, API pool $(grep -o 'MaxPoolSize=[0-9]*' <<<"${FCMS_DB:-MaxPoolSize=?}")"
say "   history: $(psql -X -At -c "SELECT min(business_date) || ' to ' || max(business_date) || ', ' || count(*) || ' shifts' FROM shift")"
LOG0=$(errors_in_log)
say ""; say "== books before the run"; audit start

if [[ " $PHASES " == *" ramp "* ]]; then
  say ""; say "== ramp: read load, $STAGE_S s a stage"
  for u in 10 25 50 100 200; do
    t0=$(date +%s)
    USERS=$u SECONDS=$STAGE_S P95_LIMIT_MS=1000 node "$LOAD" > "$OUT/ramp_$u.txt" 2>&1
    rc=$?
    rate=$(grep -oE '^[0-9]+ calls, [0-9]+ a second; statuses .*' "$OUT/ramp_$u.txt" || echo "no result")
    worst=$(awk '/^screen +calls/{f=1; next} f && /^[a-z]/ { n=NF; p95=$(n-1); name=$1; for (i=2;i<=n-4;i++) name=name" "$i; if (p95+0 > m) { m=p95+0; w=name } } END { printf "%s %d ms", w, m }' "$OUT/ramp_$u.txt")
    p50=$(awk '/^screen +calls/{f=1; next} f && /^[a-z]/ { n=NF; c+=$(n-3); s+=$(n-3)*$(n-2) } END { if (c) printf "%d", s/c }' "$OUT/ramp_$u.txt")
    say "   $(printf '%3d' $u) people: $rate"
    say "              typical call ${p50:-?} ms; slowest screen at p95: $worst; $(peak $t0); $([ $rc = 0 ] && echo PASS || echo FAIL)"
  done
  cp "$OUT/ramp_10.txt" "$OUT/alone.txt" 2>/dev/null
  audit ramp
fi

if [[ " $PHASES " == *" mixed "* ]]; then
  say ""; say "== mixed: 50 people reading while 24 write to one shift and one depot day, 60 s"
  node open_shift.mjs > "$OUT/open_shift.txt" 2>&1 || true
  node open_depot.mjs > "$OUT/open_depot.txt" 2>&1 || true
  # The race first, on a full tank: after the storm there may be nothing to race for.
  N=8 node race_bulk.mjs > "$OUT/race.txt" 2>&1
  say "   8 loads at once from one depot tank: $(grep '^tank ' "$OUT/race.txt"); $(tail -1 "$OUT/race.txt")"
  open=$(psql -X -At -c "SELECT count(*) FROM shift WHERE state = 'OPEN'")
  say "   open shifts and depot days to write to: $open"
  t0=$(date +%s)
  USERS=50 SECONDS=60 P95_LIMIT_MS=1000 node "$LOAD" > "$OUT/mixed_reads.txt" 2>&1 &
  RD=$!
  WORKERS=24 SECONDS=60 node storm.mjs > "$OUT/storm.txt" 2>&1
  wait $RD
  say "   writes: $(grep -E '^STORM' "$OUT/storm.txt" || tail -3 "$OUT/storm.txt")"
  grep -E '^  [a-z]' "$OUT/storm.txt" | sed 's/^/   /' | tee -a "$SUMMARY" >/dev/null
  say "   reads meanwhile: $(grep -oE '^[0-9]+ calls, [0-9]+ a second; statuses .*' "$OUT/mixed_reads.txt"); $(grep -E '^(PASS|FAIL)' "$OUT/mixed_reads.txt" | head -2 | tr '\n' ' ')"
  say "   $(peak $t0)"
  say "   answers that did not match the database: $(grep -c '^LIE' "$OUT/storm.txt")"
  audit mixed
fi

if [[ " $PHASES " == *" abuse "* ]]; then
  say ""; say "== abuse"
  WHO=MGR01 node fuzz.mjs > "$OUT/fuzz.txt" 2>&1
  say "   hostile values in every write: $(grep "^FUZZ" "$OUT/fuzz.txt" || tail -2 "$OUT/fuzz.txt")"
  say "   server faults among them: $(grep -c '^FAULT' "$OUT/fuzz.txt")"
  # Hostile values the server ACCEPTED: each is either harmless (a name in
  # Arabic) or a hole (a negative amount). Listed for a person to judge.
  node -e '
    const rows = JSON.parse(require("fs").readFileSync(process.argv[1]));
    const ok = rows.filter((r) => r.status < 300 && r.label !== "base");
    const by = {}; for (const r of ok) (by[r.label] ??= []).push(`${r.m} ${r.p}`);
    for (const [k, v] of Object.entries(by)) console.log(`     accepted [${k}] x${v.length}: ${[...new Set(v)].slice(0, 6).join(", ")}`);
  ' "$OUT/fuzz_MGR01.json" | tee -a "$SUMMARY"
  audit abuse
fi

if [[ " $PHASES " == *" books "* ]]; then
  say ""; say "== books after the run"
  rs=$(psql -X -v ON_ERROR_STOP=1 -f ../../db/test/running_stock.sql 2>&1); rc=$?
  say "   running stock and cost at every movement: $([ $rc = 0 ] && echo PASS || echo FAIL) $(grep -oE 'ok .*|ERROR.*' <<<"$rs" | tail -1)"
  dup=$(psql -X -At -c "SELECT count(*) FROM (SELECT book_ref FROM cash_drop WHERE book_ref IS NOT NULL GROUP BY 1 HAVING count(*) > 1) d")
  say "   cash drops saved twice under one book reference: $dup"
  neg=$(psql -X -At -c "SELECT count(*) FROM tank t WHERE t.is_active AND fn_book_stock(t.id) < 0")
  say "   tanks below zero in the books: $neg"
  say "   error-level entries in the API's log during the run: $(( $(errors_in_log) - LOG0 )) --$(error_codes)"
fi

say ""; say "== resources over the whole run: $(peak 0)"
