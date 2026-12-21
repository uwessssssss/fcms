// Cross-station and cross-company reads and writes through the real API.
// For every operation in swagger, each caller tries it with the OTHER site's
// (or other company's) ids. Pass = refused (4xx) or 2xx with none of the
// foreign ids in the answer. Any 5xx is a fault.
//   API=http://localhost:5001 PGDATABASE=fcms_fuzz node idor.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const API = process.env.API || 'http://localhost:5001';
const PW = 'Demo-2026!';
const sql = (q) => execFileSync('psql', ['-X', '-At', '-F', '|', '-c', q], { encoding: 'utf8', env: process.env }).trim();
const spec = await (await fetch(`${API}/swagger/v1/swagger.json`)).json();

let ipn = 1;
async function signIn(no, company) {
  const xff = `10.88.${Math.floor(ipn / 250)}.${ipn++ % 250}`;
  const r = await fetch(`${API}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': xff }, body: JSON.stringify({ employeeNo: no, password: PW, company }) });
  const j = await r.json();
  if (!r.ok) throw new Error(`${no} ${r.status} ${JSON.stringify(j)}`);
  return { no, token: j.token, xff, siteId: j.siteId, role: j.role };
}
async function call(u, method, url, body) {
  const t0 = performance.now();
  const res = await fetch(`${API}${url}`, { method, headers: { Authorization: 'Bearer ' + u.token, 'Content-Type': 'application/json', 'X-Forwarded-For': u.xff }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, text, ms: performance.now() - t0 };
}

const tA = sql(`SELECT id FROM tenant WHERE sign_in_code='kiboga-fuels'`);
const tB = sql(`SELECT id FROM tenant WHERE sign_in_code='second-fuels'`);
const site = Object.fromEntries(sql(`SELECT code, id FROM site`).split('\n').map((l) => l.split('|')));
const ids = (table, where, n = 40) => { try { const o = sql(`SELECT id FROM ${table} WHERE ${where} ORDER BY id LIMIT ${n}`); return o ? o.split('\n') : []; } catch { return []; } };

// Objects per scope. Table for each path's {id}.
const idTable = [
  [/^\/api\/(v1\/)?shifts\//, 'shift'], [/^\/api\/cash-drops\//, 'cash_drop'], [/^\/api\/credit\/customers\//, 'credit_customer'],
  [/^\/api\/credit\/prices\//, 'customer_price'], [/^\/api\/books\/journals\//, 'gl_journal'], [/^\/api\/money\/accounts\//, 'money_account'],
  [/^\/api\/money\/matches\//, 'bank_match'], [/^\/api\/money\/statement-lines\//, 'bank_statement_line'], [/^\/api\/credit\/payments\//, 'credit_payment'],
  [/^\/api\/forecourt\/exceptions\//, 'exception_flag'], [/^\/api\/deliveries\//, 'delivery'], [/^\/api\/dry-stock\/items\//, 'dry_item'],
  [/^\/api\/ops\/prices\//, 'price_change'], [/^\/api\/ops\/stock-counts\//, 'stock_count'], [/^\/api\/ops\/tanks\//, 'tank'],
  [/^\/api\/dry-counts\//, 'dry_count'], [/^\/api\/admin\/staff\//, 'staff'], [/^\/api\/admin\/products\//, 'product'],
  [/^\/api\/admin\/tanks\//, 'tank'], [/^\/api\/admin\/pumps\//, 'pump'], [/^\/api\/admin\/nozzles\//, 'nozzle'],
  [/^\/api\/admin\/equipment\/\{kind\}/, 'tank'], [/^\/api\/admin\/sessions\//, 'staff_session'], [/^\/api\/accounts\/expenses\//, 'expense'],
  [/^\/api\/accounts\/suppliers\//, 'supplier'], [/^\/api\/opening-balances\/accounts\//, 'opening_balance'], [/^\/api\/depot\/day\//, 'shift'],
  [/^\/api\/v1\/organisation\/companies\//, 'tenant'],
];
const siteScoped = new Set(sql(`SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name) WHERE c.column_name='site_id' AND t.table_type='BASE TABLE' AND table_schema='public'`).split('\n'));
const tenantScoped = new Set(sql(`SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name) WHERE c.column_name='tenant_id' AND t.table_type='BASE TABLE' AND table_schema='public'`).split('\n'));

function pool(table, scope) {
  // scope: {site} | {tenant}
  if (table === 'tenant') return scope.tenant ? [scope.tenant] : [];
  if (scope.site && siteScoped.has(table)) return ids(table, `site_id='${scope.site}'`);
  if (scope.site && table === 'bank_statement_line') return ids(table, `statement_id IN (SELECT id FROM bank_statement WHERE account_id IN (SELECT id FROM money_account WHERE site_id='${scope.site}'))`);
  if (scope.site && table === 'staff_session') return ids(table, `staff_id IN (SELECT id FROM staff WHERE site_id='${scope.site}')`);
  if (scope.site && table === 'credit_payment') return ids(table, `customer_id IN (SELECT id FROM credit_customer WHERE site_id='${scope.site}')`);
  if (scope.site && table === 'bank_match') return ids(table, `account_id IN (SELECT id FROM money_account WHERE site_id='${scope.site}')`);
  if (scope.tenant && tenantScoped.has(table)) return ids(table, `tenant_id='${scope.tenant}'`);
  return [];
}
// Foreign markers: ids that must not appear in a caller's answers.
function markers(scope) {
  const m = new Set();
  const add = (a) => a.forEach((x) => x && m.add(x));
  if (scope.site) { m.add(scope.site); const nm = sql(`SELECT name FROM site WHERE id='${scope.site}'`); if (nm) m.add(nm); for (const t of ['shift', 'tank', 'nozzle', 'pump', 'credit_customer', 'delivery', 'cash_drop', 'money_account', 'stock_count', 'expense']) add(ids(t, `site_id='${scope.site}'`, 400)); add(ids('staff', `site_id='${scope.site}' AND role NOT IN ('HEAD_OFFICE','AUDITOR','SYSTEM_ADMIN','ADMIN')`, 400)); }
  if (scope.tenant) { m.add(scope.tenant); for (const t of ['site', 'staff', 'product', 'gl_account', 'supplier']) add(ids(t, `tenant_id='${scope.tenant}'`, 400)); }
  return m;
}

const today = sql(`SELECT (now() AT TIME ZONE 'Africa/Kampala')::date`);
const from = sql(`SELECT ((now() AT TIME ZONE 'Africa/Kampala')::date - 60)`);

function build(path, op, scope, fallbackSite) {
  let url = path;
  for (const [re, table] of idTable) if (re.test(path)) { const p = pool(table, scope); url = url.replace('{id}', p[0] ?? '00000000-0000-4000-8000-000000000001'); break; }
  const shifts = pool('shift', scope);
  url = url.replace('{shiftId}', shifts[0] ?? '00000000-0000-4000-8000-000000000001')
    .replace('{siteId}', scope.site ?? fallbackSite).replace('{kind}', 'tank').replace('{year}', '2026').replace('{month}', '11')
    .replace('{code}', '1000').replace('{key}', 'deliveries');
  const q = [];
  for (const pa of op.parameters ?? []) {
    if (pa.in !== 'query') continue;
    const v = { from, to: today, days: 30, siteId: scope.site ?? fallbackSite, site: scope.site ?? fallbackSite, asOf: today, shiftId: shifts[0], date: today, month: '2026-11', tankId: pool('tank', scope)[0] }[pa.name];
    if (v) q.push(`${pa.name}=${encodeURIComponent(v)}`);
  }
  return url + (q.length ? '?' + q.join('&') : '');
}

const users = {
  SUP01: await signIn('SUP01', 'kiboga-fuels'), MGR01: await signIn('MGR01', 'kiboga-fuels'), ACC01: await signIn('ACC01', 'kiboga-fuels'),
  DSUP01: await signIn('DSUP01', 'kiboga-fuels'), DEP01: await signIn('DEP01', 'kiboga-fuels'),
  HO01: await signIn('HO01', 'kiboga-fuels'), AUD01: await signIn('AUD01', 'kiboga-fuels'), SYSADMIN: await signIn('SYSADMIN', 'kiboga-fuels'),
  HO01B: await signIn('HO01', 'second-fuels'),
};
const st = site['KIB01'], dp = site['KIB-DEP'];
const plan = [
  ['SUP01', { site: dp }, st], ['MGR01', { site: dp }, st], ['ACC01', { site: dp }, st],
  ['DSUP01', { site: st }, dp], ['DEP01', { site: st }, dp],
  ['HO01B', { tenant: tA, site: st }, null], ['HO01B', { tenant: tA, site: dp }, null],
  ['HO01', { tenant: tB }, st], ['AUD01', { tenant: tB }, st],
];
const ops = Object.entries(spec.paths).flatMap(([p, v]) => Object.entries(v).map(([m, o]) => [m.toUpperCase(), p, o]))
  .filter(([m, p]) => !/^\/api\/auth\/(login|logout)/.test(p));
const rows = [];
for (const [who, scope, own] of plan) {
  const u = users[who];
  const mk = markers(scope);
  for (const [m, p, o] of ops) {
    if (m !== 'GET' && !/\{(id|shiftId|siteId)\}/.test(p) && !(o.parameters ?? []).some((x) => x.name === 'siteId')) continue; // writes: only ones that name a foreign object
    const url = build(p, o, scope, own);
    // A write gets an empty body: it must still not reach the other site, nor 500.
    const r = await call(u, m, url, m === 'GET' ? undefined : {});
    const leaked = r.status < 300 ? [...mk].filter((x) => r.text.includes(x)) : [];
    const row = { who, scope: scope.tenant ? 'company' : 'site', m, p, url, status: r.status, leaked: leaked.length, sample: leaked.slice(0, 3), ms: Math.round(r.ms), body: r.status >= 500 || leaked.length || (m !== 'GET' && r.status < 300) ? r.text.slice(0, 300) : undefined };
    rows.push(row);
  }
}
fs.writeFileSync((process.env.OUT || 'out') + '/idor.json', JSON.stringify(rows, null, 1));
const bad = rows.filter((r) => r.leaked || r.status >= 500 || (r.m !== 'GET' && r.status < 300));
console.log(`IDOR: ${rows.length} calls, ${rows.filter((r) => r.status >= 500).length} server errors, ${rows.filter((r) => r.leaked).length} answers holding foreign ids, ${rows.filter((r) => r.m !== 'GET' && r.status < 300).length} foreign writes accepted`);
for (const r of bad) console.log(`BAD ${r.who} ${r.scope} ${r.m} ${r.p} -> ${r.status} leaked=${r.leaked} ${r.sample.join(',')} ${r.body ?? ''}`.slice(0, 400));
