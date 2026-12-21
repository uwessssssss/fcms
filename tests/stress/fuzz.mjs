// Hostile input on every write in swagger, as one signed-in user.
//   API=http://localhost:5001 PGDATABASE=fcms_fuzz WHO=HO01 node fuzz.mjs
// Fault = any 5xx, or a request that hangs. Accepted hostile values are listed for review.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
const API = process.env.API || 'http://localhost:5001';
const WHO = process.env.WHO || 'HO01';
const sql = (q) => { try { return execFileSync('psql', ['-X', '-At', '-c', q], { encoding: 'utf8' }).trim(); } catch { return ''; } };
const spec = await (await fetch(`${API}/swagger/v1/swagger.json`)).json();
const S = spec.components.schemas;
const xff = `10.91.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
const login = await (await fetch(`${API}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': xff }, body: JSON.stringify({ employeeNo: WHO, password: 'Demo-2026!', company: 'kiboga-fuels' }) })).json();
const site = login.siteId && login.siteId !== '00000000-0000-0000-0000-000000000000' ? login.siteId : sql(`SELECT id FROM site WHERE code='KIB01'`);
const one = (q) => sql(q).split('\n')[0] || '00000000-0000-4000-8000-000000000001';
const pick = {
  shift: one(`SELECT id FROM shift WHERE site_id='${site}' ORDER BY opened_at DESC LIMIT 1`),
  tank: one(`SELECT id FROM tank WHERE site_id='${site}' ORDER BY code`), nozzle: one(`SELECT id FROM nozzle WHERE site_id='${site}' ORDER BY code`),
  pump: one(`SELECT id FROM pump WHERE site_id='${site}' ORDER BY code`), staff: one(`SELECT id FROM staff WHERE site_id='${site}' AND role='ATTENDANT' ORDER BY employee_no`),
  customer: one(`SELECT id FROM credit_customer WHERE site_id='${site}' ORDER BY code`), product: one(`SELECT id FROM product ORDER BY code`),
  item: one(`SELECT id FROM dry_item ORDER BY id`), delivery: one(`SELECT id FROM delivery WHERE site_id='${site}' ORDER BY id DESC`),
  account: one(`SELECT id FROM money_account WHERE site_id='${site}' OR site_id IS NULL ORDER BY id`), supplier: one(`SELECT id FROM supplier ORDER BY id`),
  channel: one(`SELECT id FROM payment_channel ORDER BY id`), site,
};
const idFor = (name) => {
  const n = name.toLowerCase();
  for (const [k, v] of Object.entries({ shift: 'shift', tank: 'tank', nozzle: 'nozzle', pump: 'pump', attendant: 'staff', seller: 'staff', staff: 'staff', witness: 'staff', customer: 'customer', product: 'product', item: 'item', delivery: 'delivery', account: 'account', supplier: 'supplier', channel: 'channel', site: 'site' })) if (n.includes(k)) return pick[v];
  return pick.shift;
};
const today = new Date().toISOString().slice(0, 10);
function sample(schema, name = '', depth = 0) {
  if (!schema) return null;
  if (schema.$ref) return sample(S[schema.$ref.split('/').pop()], name, depth);
  if (schema.enum) return schema.enum[0];
  switch (schema.type) {
    case 'string': return schema.format === 'uuid' ? idFor(name) : schema.format === 'date' ? today : schema.format === 'date-time' ? new Date().toISOString() : `stress ${name}`;
    case 'number': case 'integer': return 1;
    case 'boolean': return false;
    case 'array': return depth > 3 ? [] : [sample(schema.items, name, depth + 1)];
    case 'object': default: {
      const o = {}; for (const [k, v] of Object.entries(schema.properties ?? {})) o[k] = sample(v, k, depth + 1); return o;
    }
  }
}
const hostileFor = (schema) => {
  const t = schema?.$ref ? 'object' : schema?.type;
  const common = [null, { x: 1 }, [1, 2]];
  if (t === 'number' || t === 'integer') return [...common, -1, -0.0001, 0, 1e15, 1e308, '12abc', 'NaN', 1.123456789];
  if (t === 'string' && schema.format === 'uuid') return [...common, '', 'not-a-uuid', "' OR '1'='1", '00000000-0000-0000-0000-000000000000', crypto.randomUUID()];
  if (t === 'string' && (schema.format === 'date' || schema.format === 'date-time')) return [...common, '', '1900-01-01', '2999-12-31', '2026-02-30', 'yesterday'];
  if (t === 'string') return [...common, '', ' ', 'x'.repeat(20000), "'; DROP TABLE shift; --", '<img src=x onerror=alert(1)>', '\u0000nul', '😀🛢️'];
  if (t === 'boolean') return [...common, 'yes', 2];
  if (t === 'array') return [...common, [], Array(2000).fill(0)];
  return common;
};
async function call(method, url, body) {
  const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), 20000);
  const t0 = performance.now();
  try {
    const res = await fetch(`${API}${url}`, { method, signal: ac.signal, headers: { Authorization: 'Bearer ' + login.token, 'Content-Type': 'application/json', 'X-Forwarded-For': xff }, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
    return { status: res.status, text: (await res.text()).slice(0, 240), ms: performance.now() - t0 };
  } catch (e) { return { status: 0, text: String(e), ms: performance.now() - t0 }; } finally { clearTimeout(timer); }
}
const rows = [];
const ops = Object.entries(spec.paths).flatMap(([p, v]) => Object.entries(v).map(([m, o]) => [m.toUpperCase(), p, o]))
  .filter(([m, p]) => m !== 'GET' && !/auth\/(login|logout|change-password)|revoke|switch-off|active|temporary-password|first-password|sessions/.test(p));
for (const [m, p, o] of ops) {
  const url = p.replace(/\{(\w+)(:\w+)?\}/g, (_, n) => ({ kind: 'tank', year: '2026', month: '11', code: '1000', key: 'deliveries' }[n] ?? idFor(n === 'id' ? p.split('/').slice(-2, -1)[0] : n)));
  const ref = o.requestBody?.content?.['application/json']?.schema;
  const schema = ref?.$ref ? S[ref.$ref.split('/').pop()] : ref;
  const base = sample(schema ?? { type: 'object', properties: {} });
  const cases = [['base', base], ['empty', {}], ['not json', '{"a":'], ['array', []], ['huge body', { pad: 'y'.repeat(2_000_000) }]];
  for (const [k, v] of Object.entries(schema?.properties ?? {})) for (const h of hostileFor(v)) cases.push([`${k}=${JSON.stringify(h)?.slice(0, 30)}`, { ...base, [k]: h }]);
  for (const [label, body] of cases) {
    const r = await call(m, url, body);
    rows.push({ m, p, label, status: r.status, ms: Math.round(r.ms), text: r.status >= 500 || r.status === 0 || (r.status < 300 && label !== 'base') ? r.text : undefined });
  }
}
fs.writeFileSync(`${process.env.OUT || 'out'}/fuzz_${WHO}.json`, JSON.stringify(rows, null, 1));
const by = (f) => rows.filter(f).length;
console.log(`FUZZ ${WHO}: ${ops.length} writes, ${rows.length} requests; 5xx ${by((r) => r.status >= 500)}; no answer ${by((r) => r.status === 0)}; 2xx with hostile value ${by((r) => r.status < 300 && r.label !== 'base')}; slowest ${Math.max(...rows.map((r) => r.ms))} ms`);
for (const r of rows.filter((r) => r.status >= 500 || r.status === 0)) console.log(`FAULT ${r.status} ${r.m} ${r.p} [${r.label}] ${r.text}`.slice(0, 300));
