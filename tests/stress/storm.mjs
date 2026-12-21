// Many people writing to ONE open shift and one depot day at the same moment,
// then every answer held against the database: a "saved" whose row is missing,
// or a refusal whose row exists, is a lie. Any 5xx is a fault.
//   API=... PGDATABASE=... WORKERS=24 SECONDS=60 node storm.mjs
import { signIn } from './probe.mjs';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
const sql = (q) => execFileSync('psql', ['-X', '-At', '-F', '|', '-c', q], { encoding: 'utf8' }).trim();
const WORKERS = Number(process.env.WORKERS || 24), SECONDS = Number(process.env.SECONDS || 60);
const ST = sql(`SELECT id FROM site WHERE code='KIB01'`), DP = sql(`SELECT id FROM site WHERE code='KIB-DEP'`);
const shiftId = sql(`SELECT id FROM shift WHERE site_id='${ST}' AND state='OPEN' ORDER BY opened_at DESC LIMIT 1`);
if (!shiftId) throw new Error('open a shift at KIB01 first (open_shift.mjs)');
const depDay = sql(`SELECT id FROM shift WHERE site_id='${DP}' AND state='OPEN' ORDER BY opened_at DESC LIMIT 1`);
const att = sql(`SELECT a.attendant_id FROM nozzle_assignment a WHERE a.shift_id='${shiftId}' AND a.state='ACTIVE' GROUP BY 1`).split('\n');
const noz = sql(`SELECT a.nozzle_id || '|' || n.tank_id FROM nozzle_assignment a JOIN nozzle n ON n.id=a.nozzle_id WHERE a.shift_id='${shiftId}' AND a.state='ACTIVE'`).split('\n').map((l) => l.split('|'));
const cust = sql(`SELECT id FROM credit_customer WHERE site_id='${ST}' AND is_active ORDER BY code`).split('\n');
const dcust = sql(`SELECT id FROM credit_customer WHERE site_id='${DP}' AND is_active ORDER BY code`).split('\n');
const dtanks = sql(`SELECT id FROM tank WHERE site_id='${DP}' AND is_active ORDER BY code`).split('\n');
const items = sql(`SELECT id FROM dry_item WHERE is_active ORDER BY id LIMIT 5`).split('\n');
const sups = [await signIn('SUP01'), await signIn('SUP02'), await signIn('MGR01'), await signIn('MGR02')];
const dep = [await signIn('DEP01'), await signIn('DSUP01')];
const rnd = (a) => a[Math.floor(Math.random() * a.length)];
const tag = `S${Date.now().toString(36)}`;
let seq = 0;
const log = [];
const kinds = {
  drop: async (u) => { const ref = `${tag}-D${seq++}`; const witness = u.staffId === sups[0].staffId ? sups[1].staffId : sups[0].staffId;
    const r = await u.post(`/api/shifts/${shiftId}/cash-drops`, { attendantId: rnd(att), amount: 50000 * (1 + Math.floor(Math.random() * 6)), witnessId: witness, bookRef: ref });
    return { r, check: `SELECT count(*) FROM cash_drop WHERE book_ref='${ref}'` }; },
  credit: async (u) => { const v = `${tag}-V${seq++}`; const [n] = rnd(noz);
    const r = await u.post(`/api/credit/shifts/${shiftId}/sales`, { customerId: rnd(cust), nozzleId: n, attendantId: rnd(att), litres: 5 + Math.floor(Math.random() * 40), voucherNo: v, vehicleId: null, odometer: null, signedBy: 'Storm', evidenceUrl: null });
    return { r, check: `SELECT count(*) FROM credit_sale WHERE voucher_no='${v}'` }; },
  pumptest: async (u) => { const [n] = rnd(noz); const before = `SELECT count(*) FROM pump_test WHERE shift_id='${shiftId}'`;
    const r = await u.post(`/api/forecourt/shifts/${shiftId}/pump-tests`, { nozzleId: n, canSizeLitres: 20, measuredLitres: 20 - Math.random() * 0.1, returnedToTank: true, witnessedBy: null, photoUrl: null });
    const id = /"pumpTestId":"([^"]+)"/.exec(r)?.[1]; return { r, check: id ? `SELECT count(*) FROM pump_test WHERE id='${id}'` : null }; },
  shop: async (u) => { const rc = `${tag}-R${seq++}`;
    const r = await u.post(`/api/dry-stock/shifts/${shiftId}/sales`, { sellerId: rnd(att), receiptNo: rc, customerRef: null, lines: [{ itemId: rnd(items), qty: 1 + Math.floor(Math.random() * 3), exchangeInItemId: null }] });
    return { r, check: `SELECT count(*) FROM dry_sale WHERE receipt_no='${rc}'` }; },
  bulk: async () => { if (!depDay) return null; const inv = `${tag}-B${seq++}`; const u = rnd(dep);
    const r = await u.post('/api/depot/bulk-sales', { tankId: rnd(dtanks), customerId: rnd(dcust), invoiceNo: inv, truckReg: `UBX ${seq}`, driverName: 'Storm', destination: 'Storm', meteredLitres: Number(process.env.BULK_L || 3000) + Math.floor(Math.random() * Number(process.env.BULK_L || 3000)), dippedLitres: null, basis: 'METER', unitPrice: 5600, paymentTerms: 'CASH', sealNumbers: [] });
    return { r, check: `SELECT count(*) FROM bulk_sale WHERE invoice_no='${inv}'` }; },
};
const names = process.env.KINDS ? process.env.KINDS.split(',') : Object.keys(kinds).filter((k) => k !== 'credit');
const end = Date.now() + SECONDS * 1000;
await Promise.all([...Array(WORKERS)].map(async (_, w) => {
  while (Date.now() < end) {
    const k = rnd(names); const t0 = performance.now();
    let res; try { res = await kinds[k](sups[w % sups.length]); } catch (e) { res = { r: `0 ${e}`, check: null }; }
    if (!res) continue;
    log.push({ k, status: Number(res.r.slice(0, 3)), ms: performance.now() - t0, text: res.r.slice(4, 200), check: res.check });
  }
}));
await new Promise((r) => setTimeout(r, 1000));
let lies = 0, checked = 0;
for (const x of log) {
  if (!x.check) continue;
  const n = Number(sql(x.check)); checked++;
  const saidSaved = x.status >= 200 && x.status < 300;
  if (saidSaved !== (n === 1)) { lies++; console.log(`LIE ${x.k} answered ${x.status} but rows=${n}: ${x.text}`); }
}
const by = {};
for (const x of log) { const b = (by[x.k] ??= { n: 0, ok: 0, codes: {}, ms: [] }); b.n++; if (x.status < 300) b.ok++; else { const c = /"code":"(\w+)"/.exec(x.text)?.[1] ?? x.status; b.codes[c] = (b.codes[c] ?? 0) + 1; } b.ms.push(x.ms); }
const p = (a, q) => { const s = [...a].sort((x, y) => x - y); return Math.round(s[Math.floor(s.length * q)] ?? 0); };
console.log(`STORM ${WORKERS} people, ${SECONDS}s, one open shift + one depot day: ${log.length} writes, ${log.filter((x) => x.status >= 500 || x.status === 0).length} server errors, ${lies} answers that did not match the database (of ${checked} checked)`);
for (const [k, b] of Object.entries(by)) console.log(`  ${k.padEnd(9)} ${String(b.n).padStart(5)} sent, ${String(b.ok).padStart(5)} saved, p50 ${p(b.ms, 0.5)} ms, p95 ${p(b.ms, 0.95)} ms, refused: ${JSON.stringify(b.codes)}`);
fs.writeFileSync((process.env.OUT || 'out') + '/storm.json', JSON.stringify(log));
