// =============================================================================
// FCMS v2 -- tests/load/load.mjs
//
// Twenty people using the system at once, for thirty seconds: head office,
// managers and an accountant, each reading the screens they open most. Every
// request is timed. It fails on any server error, or when the slowest 5% of
// any screen's calls take longer than a person will wait (P95_LIMIT_MS).
//
// Runs against a live API and the 90-day demo. Usage:
//   API=http://localhost:5000 PW=<demo password> node tests/load/load.mjs
// =============================================================================
const API = (process.env.API || 'http://localhost:5000').replace(/\/$/, '');
const PW = process.env.PW || process.env.DEMO_PASSWORD;
const USERS = Number(process.env.USERS || 20);
const SECONDS = Number(process.env.SECONDS || 30);
const P95_LIMIT_MS = Number(process.env.P95_LIMIT_MS || 1000);

const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
// What the screens open, weighted by how often people open them.
const READS = [
  ['dashboard', '/api/v1/dashboard/overview', 4],
  ['tanks', '/api/v1/inventory/tanks', 4],
  ['open shift', '/api/shifts/current', 3],
  ['shift log', '/api/shifts/report?days=30', 2],
  ['alerts', '/api/v1/dashboard/alerts', 2],
  ['credit customers', '/api/credit/customers', 2],
  ['deliveries', `/api/statements/deliveries?from=${day(30)}&to=${day(0)}`, 2],
  ['credit sales', `/api/statements/credit-sales?from=${day(30)}&to=${day(0)}`, 1],
  ['depot loads', `/api/depot/bulk-sales?from=${day(30)}&to=${day(0)}`, 1],
  ['losses', `/api/reports/loss/daily?from=${day(30)}&to=${day(0)}`, 1],
  ['scorecard', '/api/reports/scorecard?days=30', 1],
  ['products', '/api/v1/products', 1],
];
const WHO = ['HO01', 'MGR01', 'MGR02', 'ACC01', 'DEP01'];

async function signIn(emp, i) {
  const r = await fetch(`${API}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.90.0.${i + 1}` },
    body: JSON.stringify({ employeeNo: emp, password: PW }),
  });
  if (!r.ok) throw new Error(`${emp} could not sign in: ${r.status} ${await r.text()}`);
  return (await r.json()).token;
}

const pick = (() => {
  const bag = READS.flatMap((r) => Array(r[2]).fill(r));
  return () => bag[Math.floor(Math.random() * bag.length)];
})();

const times = new Map(READS.map(([n]) => [n, []]));
const errors = [];
const statuses = new Map();
async function user(i) {
  const emp = WHO[i % WHO.length];
  const token = await signIn(emp, i);
  const end = Date.now() + SECONDS * 1000;
  while (Date.now() < end) {
    const [name, url] = pick();
    const t0 = performance.now();
    try {
      const r = await fetch(API + url, { headers: { Authorization: `Bearer ${token}`, 'X-Forwarded-For': `10.90.0.${i + 1}` } });
      await r.arrayBuffer();
      const ms = performance.now() - t0;
      statuses.set(r.status, (statuses.get(r.status) ?? 0) + 1);
      // 403 is a role reading something it may not: correct, and still timed.
      if (r.status >= 500) errors.push(`${emp} ${name}: ${r.status}`);
      else times.get(name).push(ms);
    } catch (e) { errors.push(`${emp} ${name}: ${e.message}`); }
  }
}

// Each screen once, alone, before the crowd: what one person waits. The gap
// between this and the p95 under load is contention, not the query itself.
{
  const token = await signIn('HO01', 99);
  console.log('screen               alone ms');
  for (const [name, url] of READS) {
    const t0 = performance.now();
    const r = await fetch(API + url, { headers: { Authorization: `Bearer ${token}`, 'X-Forwarded-For': '10.90.0.100' } });
    await r.arrayBuffer();
    console.log(`${name.padEnd(20)} ${(performance.now() - t0).toFixed(0).padStart(8)}  (${r.status})`);
  }
}

const q = (a, p) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const t0 = Date.now();
await Promise.all(Array.from({ length: USERS }, (_, i) => user(i)));
const secs = (Date.now() - t0) / 1000;
let total = 0, slow = [];
console.log(`${USERS} people for ${SECONDS} s against ${API}`);
console.log('screen               calls    p50 ms   p95 ms   max ms');
for (const [name, a] of times) {
  total += a.length;
  const p95 = q(a, 0.95);
  if (p95 > P95_LIMIT_MS) slow.push(`${name} p95 ${p95.toFixed(0)} ms`);
  console.log(`${name.padEnd(20)} ${String(a.length).padStart(5)} ${q(a, 0.5).toFixed(0).padStart(8)} ${p95.toFixed(0).padStart(8)} ${Math.max(0, ...a).toFixed(0).padStart(8)}`);
}
console.log(`${total} calls, ${(total / secs).toFixed(0)} a second; statuses ${[...statuses].map(([k, v]) => `${k}:${v}`).join(' ')}`);
if (errors.length) console.log(`FAIL  ${errors.length} server errors, e.g. ${errors.slice(0, 3).join('; ')}`);
if (slow.length) console.log(`FAIL  slower than ${P95_LIMIT_MS} ms for 1 in 20 calls: ${slow.join(', ')}`);
if (!errors.length && !slow.length) console.log(`PASS  no server errors; every screen's p95 under ${P95_LIMIT_MS} ms`);
process.exit(errors.length || slow.length ? 1 : 0);
