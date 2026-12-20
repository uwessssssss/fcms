// =============================================================================
// Offline (status review of 19 Dec 2026, item 1), THROUGH THE SCREEN.
//
// A supervisor on Shift operations loses the connection: a credit sale is
// kept on the device and the bar says so; the screen still opens on a reload
// with no connection; when the connection is back the sale reaches the server
// once; a second sale on the same voucher, kept offline, is refused when it
// arrives and stays on the device with the server's reason until discarded.
//
//   BASE=... API=... PASSWORD=... PGDATABASE=fcms node offline.mjs
// Run last: it opens a shift on the first free day and leaves it open.
// =============================================================================
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const BASE = (process.env.BASE || 'http://localhost:3000').replace(/\/$/, '');
const API = (process.env.API || 'http://localhost:5000').replace(/\/$/, '');
const PASSWORD = process.env.PASSWORD || 'Demo-2026!';
const OUT = path.resolve(process.env.OUT || 'out');
fs.mkdirSync(path.join(OUT, 'shots'), { recursive: true });
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail: String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  offline: ${name}${detail ? ' -- ' + detail : ''}`);
};
const sql = (q) => execFileSync('psql', ['-d', process.env.PGDATABASE || 'fcms', '-X', '-At', '-F', '|', '-c', q],
  { encoding: 'utf8', env: { ...process.env, PGTZ: 'Africa/Kampala' } }).trim();

// ---- an open shift at SUP01's station (through the API) ---------------------
const login = await fetch(`${API}/api/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.60.0.9' },
  body: JSON.stringify({ employeeNo: 'SUP01', password: PASSWORD }),
});
const me = await login.json();
const token = me.token;
if (!token) { console.log(`FAIL  offline: SUP01 signs in -- ${login.status} ${JSON.stringify(me).slice(0, 200)}`); process.exit(1); }
const call = async (method, url, body) => {
  const r = await fetch(API + url, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'X-Forwarded-For': '10.60.0.9' }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let d; try { d = JSON.parse(t); } catch { d = t; }
  return { status: r.status, data: d };
};
// The signed-in SUP01's own station: the interaction test onboards a second
// company, which has its own SUP01.
const site = me.siteId;
let shiftId = sql(`SELECT id FROM shift WHERE site_id = '${site}' AND state = 'OPEN' LIMIT 1`);
if (!shiftId) {
  const free = sql(`SELECT d::date || '|' || l FROM generate_series(fn_business_date('${site}', now()), fn_business_date('${site}', now()) + 5, interval '1 day') d,
                           unnest(ARRAY['DAY','MID','NIGHT']) l
                     WHERE NOT EXISTS (SELECT 1 FROM shift WHERE site_id = '${site}' AND business_date = d::date AND label = l)
                     ORDER BY d, l LIMIT 1`).split('|');
  const tanks = sql(`SELECT id FROM tank WHERE site_id = '${site}' AND is_active ORDER BY code`).split('\n');
  const dip = (t) => Number(sql(`SELECT round(product_litres, 1) FROM dip_reading WHERE tank_id = '${t}' ORDER BY captured_at DESC, id DESC LIMIT 1`));
  const nz = sql(`SELECT id FROM nozzle WHERE site_id = '${site}' AND is_active ORDER BY code LIMIT 2`).split('\n');
  const att = sql(`SELECT id FROM staff WHERE site_id = '${site}' AND role = 'ATTENDANT' AND is_active ORDER BY employee_no LIMIT 2`).split('\n');
  const o = await call('POST', '/api/shifts/open', {
    label: free[1], businessDate: free[0],
    openingDips: tanks.map((t) => ({ tankId: t, productLitres: dip(t), waterLitres: 0 })),
    roster: nz.map((n, i) => ({ nozzleId: n, attendantId: att[i], volumeTotalizer: null, electronicTotalizer: null, photoUrl: null })),
  });
  shiftId = o.data?.shiftId;
  check('a shift is open to work on', o.status === 200 && shiftId, `${o.status} ${JSON.stringify(o.data).slice(0, 160)}`);
}
// the pump-speed check counts hours since the opening: give the test room
sql(`UPDATE shift SET opened_at = opened_at - interval '8 hours' WHERE id = '${shiftId}' AND opened_at > now() - interval '1 hour'`);

const voucher = 'OFF-' + Date.now().toString(36).toUpperCase();
const inServer = () => Number(sql(`SELECT count(*) FROM credit_sale WHERE shift_id = '${shiftId}' AND voucher_no = '${voucher}'`));

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'X-Forwarded-For': '10.60.0.10' } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const settle = async () => { try { await page.waitForLoadState('networkidle', { timeout: 15000 }); } catch { /* polls */ } await page.waitForTimeout(700); };
const shot = (n) => page.screenshot({ path: path.join(OUT, `shots/offline-${n}.png`), fullPage: true }).catch(() => {});
const seen = async (re, ms = 15000) => { try { await page.getByText(re).first().waitFor({ timeout: ms }); return true; } catch { return false; } };

const sale = async (litres) => {
  const card = page.locator('[data-entry="credit"]');
  await card.locator('select').nth(0).selectOption({ index: 1 });
  await card.locator('select').nth(1).selectOption({ index: 1 });
  await card.getByPlaceholder('Litres').fill(String(litres));
  await card.getByPlaceholder('Voucher no.').fill(voucher);
  await card.getByRole('button', { name: 'Record credit sale' }).click();
};

try {
  await page.goto(BASE + '/sign-up-login-screen', { waitUntil: 'domcontentloaded' });
  await page.fill('#email', 'SUP01'); await page.fill('#password', PASSWORD); await page.click('button[type="submit"]');
  await page.waitForURL((u) => !u.pathname.startsWith('/sign-up-login-screen'), { timeout: 20000 });
  await page.goto(BASE + '/shift-operations', { waitUntil: 'domcontentloaded' }); await settle();
  // the offline shell takes over this page, then keeps it
  const sw = await page.evaluate(async () => {
    if (!('serviceWorker' in navigator)) return 'none';
    const t = new Promise((r) => setTimeout(() => r('timeout'), 15000));
    return Promise.race([navigator.serviceWorker.ready.then(() => 'ready'), t]);
  });
  await page.reload({ waitUntil: 'domcontentloaded' }); await settle();
  check('the offline shell is running', sw === 'ready', sw);
  check('Shift operations shows the credit sale form', await page.locator('[data-entry="credit"]').count() === 1);

  // ---- the connection drops -------------------------------------------------
  await ctx.setOffline(true);
  check('the bar says there is no connection', await seen(/No connection\. Entries for the open shift are saved/));
  await sale(12);
  check('a credit sale with no connection is kept on the device', await seen(/saved on this device/));
  await page.waitForTimeout(500);
  check('the bar counts it as waiting', await page.locator('[data-outbox-waiting="1"]').count() === 1);
  check('nothing has reached the server yet', inServer() === 0, `${inServer()} rows`);
  await shot('kept');

  // the same voucher again, still offline: kept, and refused when it arrives
  await sale(8);
  await page.waitForTimeout(500);
  check('a second sale is kept too', await page.locator('[data-outbox-waiting="2"]').count() === 1);

  // a reload with no connection still opens the screen
  await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => undefined); await page.waitForTimeout(2500);
  check('with no connection the screen still opens on a reload', await page.locator('[data-entry="credit"]').count() === 1);
  check('and still shows what waits', await page.locator('[data-outbox-waiting="2"]').count() === 1);
  await shot('offline-reload');

  // ---- the connection is back -----------------------------------------------
  await ctx.setOffline(false);
  let arrived = false;
  for (let i = 0; i < 40 && !arrived; i++) { await page.waitForTimeout(1000); arrived = inServer() >= 1; }
  check('when the connection is back the sale reaches the server once', arrived && inServer() === 1, `${inServer()} rows`);
  check('the second, on the same voucher, is refused and kept with the reason', await page.locator('[data-outbox-refused="1"]').count() === 1 || await seen(/refused 1 entry/));
  await page.getByRole('button', { name: /^Show (it|them)$/ }).click();
  check('the reason is the server\'s own words', await seen(/voucher .* is already billed/i, 5000));
  await shot('refused');
  await page.getByRole('button', { name: 'Discard' }).first().click();
  await page.getByRole('button', { name: 'Yes, discard' }).click();
  await page.waitForTimeout(500);
  check('discarded, the bar goes', await page.locator('[data-offline-bar]').count() === 0);
  check('and still one sale on the server', inServer() === 1);
  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) {
  check('the run finished', false, e.message);
  await shot('error');
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} offline checks pass`);
fs.writeFileSync(path.join(OUT, 'OFFLINE.json'), JSON.stringify(results, null, 2));
process.exit(failed ? 1 : 0);
