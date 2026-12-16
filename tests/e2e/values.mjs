// =============================================================================
// FCMS -- are the numbers right? Logic, truth and display, on the real stack.
//
//   BASE=... API=... PASSWORD=... PGHOST=... PGPORT=... PGUSER=... node values.mjs
//
// For each screen below, head office opens it and the test keeps the exact
// response the screen received. Then:
//   logic    the figures obey their identities (debits = credits, the balance
//            sheet balances, the profit is the balance sheet's earnings, a
//            total is the sum of its parts)
//   truth    they are what the database holds (recomputed in SQL)
//   display  the screen shows them (formatted in the browser with the
//            screen's own formatter, so a locale cannot make a false failure)
// Writes out/VALUES.md; exits 1 on any failure.
// =============================================================================
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const BASE = (process.env.BASE || 'http://localhost:3000').replace(/\/$/, '');
const API = (process.env.API || 'http://localhost:5000').replace(/\/$/, '');
const PASSWORD = process.env.PASSWORD || 'Demo-2026!';
const OUT = path.resolve(process.env.OUT || 'out');
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const near = (a, b, tol = 0.011) => Math.abs(Number(a) - Number(b)) <= tol;
function check(area, screen, name, ok, detail = '') {
  results.push({ area, screen, name, ok: !!ok, detail: String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  [${area}] ${screen}: ${name}${detail ? ' -- ' + detail : ''}`);
}
const sum = (xs, f) => xs.reduce((t, x) => t + Number(f(x) || 0), 0);
// On the stations' clock, as the API's sessions are (Program.cs), so a check
// run between midnight and 03:00 dates things the same way.
const sql = (q) => execFileSync('psql', ['-d', process.env.PGDATABASE || 'fcms', '-X', '-At', '-F', '|', '-c', q],
  { encoding: 'utf8', env: { ...process.env, PGTZ: 'Africa/Kampala' } }).trim();

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, extraHTTPHeaders: { 'X-Forwarded-For': '10.30.0.1' } });
const page = await ctx.newPage();
const seen = new Map();   // API path -> last JSON the screen received
page.on('response', async (res) => {
  if (!res.url().startsWith(API) || res.status() !== 200) return;
  try { seen.set(new URL(res.url()).pathname, await res.json()); } catch { /* not JSON */ }
});
const settle = async () => { try { await page.waitForLoadState('networkidle', { timeout: 15000 }); } catch { /* polls */ } await page.waitForTimeout(800); };
const open = async (route) => { seen.clear(); await page.goto(BASE + route, { waitUntil: 'domcontentloaded' }); await settle(); };
const tab = async (label) => { seen.clear(); await page.locator('main').getByText(label, { exact: true }).first().click(); await settle(); };
const text = () => page.locator('main').innerText();
// Format in the page, as the screen does.
const fmtIn = (v, min, max) => page.evaluate(([v, min, max]) => Number(v).toLocaleString('en-UG', { minimumFractionDigits: min, maximumFractionDigits: max }), [v, min, max]);
const shows = async (screen, name, s) => { const t = await text(); check('display', screen, name, t.includes(s), t.includes(s) ? s : `"${s}" not on screen`); };

// Sign in as head office.
await page.goto(BASE + '/sign-up-login-screen', { waitUntil: 'domcontentloaded' });
await page.fill('#email', 'HO01'); await page.fill('#password', PASSWORD); await page.click('button[type="submit"]');
await page.waitForURL((u) => !u.pathname.startsWith('/sign-up-login-screen'), { timeout: 20000 });
await settle();

// ---- Dashboard ---------------------------------------------------------------
{
  await open('/');
  const o = seen.get('/api/v1/dashboard/overview');
  if (!o) check('logic', 'Dashboard', 'overview received', false);
  else {
    check('logic', 'Dashboard', 'total revenue = sum of the sites', near(o.totalRevenue, sum(o.sites, (s) => s.todayRevenue), 0.5), `${o.totalRevenue} vs ${sum(o.sites, (s) => s.todayRevenue)}`);
    check('logic', 'Dashboard', 'total litres = sum of the sites', near(o.totalLitres, sum(o.sites, (s) => s.litresDispensed), 0.5), `${o.totalLitres} vs ${sum(o.sites, (s) => s.litresDispensed)}`);
    check('logic', 'Dashboard', 'pumps active <= pumps', o.pumpsActive <= o.pumpsTotal, `${o.pumpsActive} of ${o.pumpsTotal}`);
    await shows('Dashboard', 'shows the total revenue', 'UGX ' + await fmtIn(o.totalRevenue, 0, 0));
  }
  // The checks above pass on 0 = 0 when nothing has traded today, which proves
  // nothing about the sums (audit, 15 Dec 2026). Ask for the demo's last
  // trading day, and hold the totals to the database's, which must not be 0.
  const tenant = sql(`SELECT t.id FROM tenant t JOIN staff s ON s.tenant_id = t.id WHERE s.employee_no = 'HO01' AND t.is_active
                       ORDER BY t.created_at LIMIT 1`);
  const lastDay = sql(`SELECT max(business_date) FROM shift WHERE tenant_id = '${tenant}' AND state IN ('DECLARED','APPROVED','POSTED')`);
  const token = (await page.context().cookies()).find((c) => c.name === 'fcms_session')?.value;
  const od = await (await fetch(`${API}/api/v1/dashboard/overview?date=${lastDay}`, {
    headers: { Authorization: 'Bearer ' + token, 'X-Forwarded-For': '10.30.0.2' } })).json();
  const [dbRev, dbLit] = sql(`SELECT round(COALESCE(sum(round(md.litres * md.unit_price, 2)), 0), 2), round(COALESCE(sum(md.litres), 0), 3)
                               FROM shift s JOIN meter_event me ON me.shift_id = s.id
                               JOIN metered_disposition md ON md.meter_event_id = me.id AND md.kind = 'SALE'
                              WHERE s.tenant_id = '${tenant}' AND s.business_date = '${lastDay}'`).split('|').map(Number);
  check('truth', 'Dashboard', `the last trading day (${lastDay}) sold something`, dbRev > 0 && dbLit > 0, `${dbRev} / ${dbLit} L`);
  check('truth', 'Dashboard', `revenue on ${lastDay} is the database's, and the sum of the sites`,
    near(od.totalRevenue, dbRev, 0.5) && near(od.totalRevenue, sum(od.sites, (x) => x.todayRevenue), 0.5), `${od.totalRevenue} vs ${dbRev}`);
  check('truth', 'Dashboard', `litres on ${lastDay} are the database's, and the sum of the sites`,
    near(od.totalLitres, dbLit, 0.5) && near(od.totalLitres, sum(od.sites, (x) => x.litresDispensed), 0.5), `${od.totalLitres} vs ${dbLit}`);
}

// ---- Tank inventory ------------------------------------------------------------
{
  await open('/inventory/tanks');
  const tanks = seen.get('/api/v1/inventory/tanks') || [];
  check('logic', 'Tanks', 'tanks received', tanks.length > 0, `${tanks.length}`);
  for (const t of tanks) {
    const db = Number(sql(`WITH d AS (SELECT DISTINCT ON (tank_id) tank_id, product_litres FROM dip_reading ORDER BY tank_id, captured_at DESC)
                           SELECT COALESCE((SELECT product_litres FROM d WHERE tank_id = '${t.id}'), fn_book_stock('${t.id}'))`));
    check('truth', 'Tanks', `${t.code}: litres are the database's (last dip, else book)`, near(t.currentLitres, db, 0.01), `${t.currentLitres} vs ${db}`);
    check('logic', 'Tanks', `${t.code}: fill % = litres / capacity`, near(t.fillPct, Math.round((t.currentLitres / t.capacityLitres) * 1000) / 10, 0.051), `${t.fillPct}%`);
    // To the litre, as lib/format writes it (en-GB, whole litres): it was
    // checked rounded to 0.1k, which hid any figure off by up to 50 L.
    const L = (n) => `${Math.round(n).toLocaleString('en-GB')} L`;
    await shows('Tanks', `${t.code} shows its litres`, `${L(t.currentLitres)} of ${L(t.capacityLitres)}`);
    const [st, ro] = sql(`SELECT fn_tank_status('${t.id}'), reorder_litres FROM tank WHERE id = '${t.id}'`).split('|');
    check('truth', 'Tanks', `${t.code}: status is the database's (${st})`, t.status === st, `${t.status} vs ${st}`);
    check('truth', 'Tanks', `${t.code}: reorder level is the database's`, near(t.reorderLitres, Number(ro)), `${t.reorderLitres} vs ${ro}`);
    check('logic', 'Tanks', `${t.code}: critical exactly when at or below its reorder level`,
      t.status === 'replenishing' || (t.status === 'critical') === (t.currentLitres <= t.reorderLitres), `${t.currentLitres} L, level ${t.reorderLitres}, ${t.status}`);
    const drawn = await page.locator(`[data-reorder="${Number(ro)}"]`).count();
    check('display', 'Tanks', `${t.code} shows its reorder level`, drawn > 0);
  }
  // Raise one tank's level above what it holds, through the API the tank form
  // uses: it goes critical, the dashboard counts it and lists it as an alert.
  const t0 = tanks.find((t) => t.status === 'normal' || t.status === 'low');
  if (t0) {
    const token = (await page.context().cookies()).find((c) => c.name === 'fcms_session')?.value;
    const h = { Authorization: 'Bearer ' + token, 'X-Forwarded-For': '10.30.0.1', 'Content-Type': 'application/json' };
    const cur = await (await fetch(`${API}/api/admin/tanks/${t0.id}`, { headers: h })).json();
    const level = Math.min(Math.ceil(t0.currentLitres) + 1000, t0.capacityLitres - 1);
    const put = await fetch(`${API}/api/admin/tanks/${t0.id}`, { method: 'PUT', headers: h, body: JSON.stringify({ ...cur, reorderLitres: level }) });
    check('logic', 'Tanks', `${t0.code}: head office sets its reorder level to ${level} L`, put.ok && Number(sql(`SELECT reorder_litres FROM tank WHERE id = '${t0.id}'`)) === level, `${put.status}`);
    await open('/');
    const o = seen.get('/api/v1/dashboard/overview');
    const dbOrder = Number(sql(`SELECT count(*) FROM tank t JOIN staff s ON s.tenant_id = t.tenant_id JOIN tenant tn ON tn.id = t.tenant_id
                                WHERE s.employee_no = 'HO01' AND tn.is_active AND t.is_active AND fn_tank_status(t.id) = 'critical'
                                  AND tn.id = (SELECT tenant_id FROM tank WHERE id = '${t0.id}')`));
    check('truth', 'Dashboard', 'tanks to order is the database\'s count', o && sum(o.sites, (x) => x.tanksToOrder) === dbOrder, `${o && sum(o.sites, (x) => x.tanksToOrder)} vs ${dbOrder}`);
    const al = (seen.get('/api/v1/dashboard/alerts') || []).find((x) => x.id === `tank:${t0.id}`);
    check('display', 'Dashboard', `${t0.code} is in the alerts, as stock, linked to its tank`, al && al.kind === 'stock' && al.link === `/inventory/tanks?tank=${t0.id}`, al ? al.message : 'not listed');
    // Put it back: later checks read the demo as it was.
    await fetch(`${API}/api/admin/tanks/${t0.id}`, { method: 'PUT', headers: h, body: JSON.stringify(cur) });
    check('logic', 'Tanks', `${t0.code}: its level put back`, Number(sql(`SELECT reorder_litres FROM tank WHERE id = '${t0.id}'`)) === Number(cur.reorderLitres));
  }
}

// ---- Credit customers ------------------------------------------------------------
{
  await open('/credit-customers');
  const cs = (seen.get('/api/credit/customers') || []).filter((c) => c.isActive);
  check('logic', 'Credit customers', 'customers received', cs.length > 0, `${cs.length}`);
  for (const c of cs) {
    const db = Number(sql(`SELECT balance FROM fn_customer_headroom('${c.id}')`));
    check('truth', 'Credit customers', `${c.code}: balance is the database's`, near(c.balance, db), `${c.balance} vs ${db}`);
    check('logic', 'Credit customers', `${c.code}: headroom = limit - balance`, near(c.headroom, c.creditLimit - c.balance), `${c.headroom}`);
    // As the screen writes it: whole shillings or two places; paid ahead in words.
    const b = Math.abs(c.balance), dp = Number.isInteger(b) ? 0 : 2;
    await shows('Credit customers', `${c.code} shows its balance`,
      c.balance < 0 ? `UGX ${await fmtIn(b, dp, dp)} paid ahead` : 'UGX ' + await fmtIn(b, dp, dp));
  }
}

// ---- Shift reports ---------------------------------------------------------------
// The shift figures, as the screen gets them, against the database's records
// (themselves proven against the raw readings by tools/audit/shift_math.sql).
{
  await open('/shift-closure/reports');
  const rows = seen.get('/api/shifts/report') || [];
  const db14 = Number(sql(`SELECT count(*) FROM shift WHERE state <> 'OPEN' AND business_date > (now() AT TIME ZONE 'Africa/Kampala')::date - 14`));
  check('truth', 'Shift reports', 'head office sees every station\'s and depot\'s shifts', rows.length === Math.min(db14, 500), `${rows.length} on screen, ${db14} in the database`);
  // The demo ages: for the arithmetic, every shift it has.
  const token = (await page.context().cookies()).find((c) => c.name === 'fcms_session')?.value;
  const all = rows.length ? rows : await (await fetch(`${API}/api/shifts/report?days=400`, { headers: { Authorization: 'Bearer ' + token, 'X-Forwarded-For': '10.30.0.1' } })).json();
  check('logic', 'Shift reports', 'rows to check', all.length > 0, `${all.length}`);
  const unbalanced = all.filter((r) => !near(Number(r.salesValue) + Number(r.shopValue),
    Number(r.cashDeclared) + Number(r.electronicDeclared) + Number(r.creditTotal) + Number(r.priceAgreementTotal)
    + Number(r.discountTotal) + Number(r.shortageRaised) - Number(r.overageRaised)));
  check('logic', 'Shift reports', 'every shift: fuel + shop = cash + electronic + credit + agreed + discounts + shortage - overage',
    unbalanced.length === 0, unbalanced.slice(0, 3).map((r) => `${r.businessDate} ${r.label}`).join(', '));
  const ids = all.map((r) => `'${r.id}'`).join(',');
  const dbRows = new Map(sql(`
    SELECT s.id,
           COALESCE((SELECT SUM(m.amount) FROM money_movement m WHERE m.shift_id = s.id AND m.entry = 'SALE' AND m.dry_sale_id IS NULL), 0),
           COALESCE((SELECT SUM(m.amount) FROM money_movement m WHERE m.shift_id = s.id AND m.dry_sale_id IS NOT NULL), 0),
           COALESCE((SELECT -SUM(m.amount) FROM money_movement m WHERE m.shift_id = s.id AND m.settlement = 'CASH'), 0),
           COALESCE((SELECT SUM(ss.amount) FROM staff_shortage ss WHERE ss.shift_id = s.id), 0),
           COALESCE((SELECT SUM(md.litres) FROM metered_disposition md JOIN meter_event me ON me.id = md.meter_event_id
                      WHERE me.shift_id = s.id AND md.kind = 'SALE'), 0)
      FROM shift s WHERE s.id IN (${ids || "'00000000-0000-0000-0000-000000000000'"})`).split('\n').filter(Boolean)
    .map((l) => { const [id, fuel, shop, cash, short, litres] = l.split('|'); return [id, { fuel, shop, cash, short, litres }]; }));
  const off = (f, g) => all.filter((r) => !near(f(r), g(dbRows.get(r.id) || {})));
  for (const [name, f, g] of [
    ['fuel sales = what the attendants were charged', (r) => r.salesValue, (d) => d.fuel],
    ['shop sales = what the sellers were charged', (r) => r.shopValue, (d) => d.shop],
    ['cash = the cash and drops handed in', (r) => r.cashDeclared, (d) => d.cash],
    ['shortage = the shortages raised against attendants', (r) => r.shortageRaised, (d) => d.short],
    ['litres = the litres sold through the meters', (r) => r.salesLitres, (d) => d.litres],
  ]) {
    const bad = off(f, g);
    check('truth', 'Shift reports', name, bad.length === 0, bad.length ? `${bad.length} shifts, e.g. ${f(bad[0])} vs ${g(dbRows.get(bad[0].id) || {})}` : `${all.length} shifts`);
  }
  const noSite = all.filter((r) => !r.siteName);
  check('display', 'Shift reports', 'every row names its site', noSite.length === 0, `${noSite.length} without`);
  if (rows.length) {
    const fuelShop = sum(rows, (r) => Number(r.salesValue) + Number(r.shopValue));
    await shows('Shift reports', 'total sales card = fuel + shop of the listed shifts', 'UGX ' + await fmtIn(fuelShop, 2, 2));
    await tab('Sales & payments');
    const marks = await page.locator('main td[data-balances]').evaluateAll((els) => els.map((e) => e.getAttribute('data-balances')));
    check('display', 'Shift reports', 'Sales & Payments: every row shows it balances', marks.length === rows.length && marks.every((m) => m === 'yes'),
      `${marks.filter((m) => m === 'yes').length} of ${rows.length} rows balance on screen`);
    const t = await text();
    check('display', 'Shift reports', 'no made-up fuel price on the gain/loss value', !t.includes('1.589'));
  }
}

// ---- A shift, opened: each attendant's statement --------------------------------
// From the meters to the cash in hand, as the close screen shows it (730).
{
  const token = (await page.context().cookies()).find((c) => c.name === 'fcms_session')?.value;
  const get = async (u) => { const r = await fetch(`${API}${u}`, { headers: { Authorization: 'Bearer ' + token, 'X-Forwarded-For': '10.30.0.1' } }); return r.ok ? r.json() : { status: r.status }; };
  // Every shift with a shortage, and ten more.
  const ids = sql(`(SELECT DISTINCT shift_id FROM staff_shortage) UNION ALL (SELECT id FROM shift WHERE state <> 'OPEN' ORDER BY closed_at DESC LIMIT 10)`).split('\n').filter(Boolean);
  let n = 0; const bad = { litres: [], expected: [], balance: [], flag: [], db: [] };
  for (const id of [...new Set(ids)]) {
    const d = await get(`/api/shifts/${id}`);
    for (const c of d.cashUps || []) {
      n++;
      const tag = `${d.shift.businessDate} ${d.shift.label} ${c.fullName}`;
      if (!near(c.meteredLitres - c.testLitres - c.ownUseLitres - c.returnedLitres, c.soldLitres, 0.001)) bad.litres.push(tag);
      if (!near(c.fuelValue + c.shopValue - c.mobileMoney - c.cardAndVouchers - c.creditTotal - c.agreedPrices - c.discountTotal - c.cashDropped, c.expectedCash)) bad.expected.push(tag);
      if (!near(c.expectedCash - c.cashAtClose, c.shortageRaised - c.overageRaised)) bad.balance.push(tag);
      if (c.isBalanced !== (Number(c.shortageRaised) === 0 && Number(c.overageRaised) === 0)) bad.flag.push(tag);
      const dbShort = Number(sql(`SELECT COALESCE(SUM(amount), 0) FROM staff_shortage WHERE cash_up_id = '${c.cashUpId}'`));
      if (!near(dbShort, c.shortageRaised)) bad.db.push(`${tag}: ${c.shortageRaised} vs ${dbShort}`);
    }
  }
  check('logic', 'Shift detail', 'cash-ups to check', n > 0, `${n}`);
  check('logic', 'Shift detail', 'litres sold = metered - tests - own use - returned to tank', bad.litres.length === 0, bad.litres.slice(0, 3).join(', '));
  check('logic', 'Shift detail', 'cash expected = fuel + shop - mobile money - card - credit - agreed prices - discounts - drops', bad.expected.length === 0, bad.expected.slice(0, 3).join(', '));
  check('logic', 'Shift detail', 'cash expected - cash counted = shortage - overage', bad.balance.length === 0, bad.balance.slice(0, 3).join(', '));
  check('logic', 'Shift detail', 'an attendant short or over is never shown as balanced', bad.flag.length === 0, bad.flag.slice(0, 3).join(', '));
  check('truth', 'Shift detail', 'each shortage is the one raised against that attendant', bad.db.length === 0, bad.db.slice(0, 3).join(', '));

  // Site Operations: each shift's sales on the station's busiest recent day.
  const [site, day] = sql(`SELECT s.site_id, s.business_date FROM shift s JOIN site t ON t.id = s.site_id AND t.kind = 'STATION'
                            WHERE s.state <> 'OPEN' ORDER BY s.business_date DESC LIMIT 1`).split('|');
  const pts = await get(`/api/v1/sites/${site}/analytics/by-shift?date=${day}`);
  const offPts = (Array.isArray(pts) ? pts : []).filter((p) => !near(p.revenue, Number(sql(
    `SELECT COALESCE(SUM(amount), 0) FROM money_movement WHERE shift_id = '${p.shiftId}' AND entry = 'SALE' AND dry_sale_id IS NULL`))));
  check('truth', 'Site operations', 'each shift\'s fuel sales = what its attendants were charged', Array.isArray(pts) && pts.length > 0 && offPts.length === 0,
    Array.isArray(pts) ? `${pts.length} shifts on ${day}, ${offPts.length} off` : `status ${pts.status}`);
}

// ---- The screens head office reads (sixth pass) -------------------------------
{
  // Overview: the real day, the real number of sites, no typed-in trends.
  await open('/');
  const o = seen.get('/api/v1/dashboard/overview');
  const t = await text();
  check('display', 'Overview', 'says how many sites there are', o && t.includes(`${o.sites.length} location${o.sites.length === 1 ? '' : 's'}`), o ? `${o.sites.length}` : 'no overview');
  check('display', 'Overview', 'no made-up date or trend', !/15 September 2026|\+8\.4% vs yesterday|-4% vs this time yesterday|\+3\.1% vs yesterday/.test(t));

  // Management pack: the bottom line is the company's, as the site table is.
  await open('/management-reports');
  const pack = seen.get('/api/reports/directors');
  if (pack) {
    // The site table is pump and depot sales; the pack adds the shop.
    const siteRevenue = sum(pack.sites || [], (x) => x.revenue);
    const shop = Number(sql(`SELECT COALESCE(SUM(dsl.line_amount), 0) FROM dry_sale ds JOIN dry_sale_line dsl ON dsl.sale_id = ds.id
                              JOIN shift s ON s.id = ds.shift_id WHERE s.business_date BETWEEN '${String(pack.from).slice(0, 10)}' AND '${String(pack.to).slice(0, 10)}'`));
    check('logic', 'Management pack', 'revenue = every site\'s pump and depot sales + shop sales', near(pack.revenue, siteRevenue + shop, 1), `${pack.revenue} vs ${siteRevenue} + ${shop}`);
  } else check('logic', 'Management pack', 'received', false);

  // Losses: negative is fuel missing -- the screen says it that way round.
  await open('/losses');
  const daily = seen.get('/api/reports/loss/daily') || [];
  const total = sum(daily, (r) => r.lossLitres);
  const lt = await text();
  const words = total <= -0.05 ? 'Fuel the books expect that the dips did not find' : total >= 0.05 ? 'More fuel than the books expect' : 'The tanks agree with the books';
  check('display', 'Losses', 'says loss or gain the database\'s way round', lt.includes(words), `${total.toFixed(2)} L: "${words}"`);
  // The period the screen shows, from its own date fields. The calendar date was
  // wrong here: at 01:00 in Kampala it is the 1st, but the station's business day
  // (which starts in the morning) is still the last day of the month before.
  const [pFrom, pTo] = await page.locator('main input[type="date"]').evaluateAll((els) => els.slice(0, 2).map((e) => e.value));
  const dbTotal = Number(sql(`SELECT COALESCE(SUM(loss_litres), 0) FROM v_daily_stock_loss
                               WHERE business_date BETWEEN '${pFrom}' AND '${pTo}'`));
  check('truth', 'Losses', 'the period\'s total is every site\'s', near(total, dbTotal, 0.01), `${total} vs ${dbTotal}`);

  // Products: the price and cost the books hold, not UGX 0.
  await open('/products');
  const prods = seen.get('/api/v1/products') || [];
  const badPrice = prods.filter((p) => !near(p.pumpPrice ?? 0, Number(sql(`SELECT COALESCE((SELECT new_price FROM price_change WHERE product_id = '${p.id}' AND status = 'EXECUTED' ORDER BY effective_from DESC LIMIT 1), 0)`))));
  check('truth', 'Products', 'pump price = the last price executed', prods.length > 0 && badPrice.length === 0, badPrice.map((p) => p.code).join(' '));
  check('logic', 'Products', 'every fuel in stock has a cost', prods.every((p) => !(p.stockLitres > 0) || (p.costPrice ?? 0) > 0), prods.map((p) => `${p.code} ${p.costPrice}`).join(', '));

  // Pump setup: every nozzle shows its tank.
  await open('/pump-setup');
  check('display', 'Pump setup', 'no nozzle says "No tank linked"', !(await text()).includes('No tank linked'));

  // Tank inventory: the sites it counts are the sites it shows.
  await open('/inventory/tanks');
  const tanks = seen.get('/api/v1/inventory/tanks') || [];
  const nSites = new Set(tanks.map((x) => x.site).filter(Boolean)).size;
  check('display', 'Tank inventory', 'counts the sites it shows', (await text()).includes(`${nSites}\n`) || (await text()).includes(`${nSites} `), `${nSites}`);
}

// ---- Books ---------------------------------------------------------------------
{
  await open('/books');
  const controls = seen.get('/api/books/controls') || [];
  check('logic', 'Books', 'controls received', controls.length > 0, `${controls.length}`);
  for (const c of controls.filter((c) => c.ok === false)) {
    // The demo plants two bank problems for the reconciliation to find.
    const planted = c.control.startsWith('Bank');
    check('logic', 'Books', `control ${c.control} ${c.detail}`, planted, `${planted ? 'planted in the demo: ' : ''}off by ${c.difference}`);
  }

  // No trial balance or balance sheet any more: the ledger is underneath the
  // shift controls, not a screen. It must still balance, journal by journal.
  for (const gone of ['Trial balance', 'Balance sheet'])
    check('display', 'Books', `no ${gone} tab`, (await page.locator('main').getByText(gone, { exact: true }).count()) === 0);
  const unbalanced = sql(`SELECT count(*) FROM (SELECT journal_id FROM gl_line GROUP BY journal_id HAVING SUM(amount) <> 0) x`);
  check('logic', 'Books', 'every journal: debits = credits (database)', unbalanced === '0', `${unbalanced} unbalanced`);

  {
    const token = (await page.context().cookies()).find((c) => c.name === 'fcms_session')?.value;
    for (const url of ['/api/books/trial-balance', '/api/books/balance-sheet', '/api/books/years/2025/close']) {
      const r = await fetch(`${API}${url}`, { method: url.endsWith('close') ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token, 'X-Forwarded-For': '10.30.0.2' } });
      check('logic', 'Books', `${url} is gone`, r.status === 404 || r.status === 405, `${r.status}`);
    }
  }

  await tab('Profit & loss');
  const pl = seen.get('/api/books/profit-and-loss');
  if (pl) {
    check('logic', 'Profit & loss', 'total income = sum of income lines', near(pl.totalIncome, sum(pl.income, (l) => l.amount), 0.5));
    check('logic', 'Profit & loss', 'net profit = gross profit - expenses', near(pl.netProfit, Number(pl.grossProfit) - Number(pl.totalExpenses), 0.5), `${pl.netProfit}`);
    check('logic', 'Profit & loss', 'gross profit = income - cost of sales', near(pl.grossProfit, Number(pl.totalIncome) - sum(pl.costOfSales, (l) => l.amount), 0.5), `${pl.grossProfit}`);

    // The books count a day as the station does (760): fuel sales in the profit
    // and loss for this month = what the station screens say was sold, by
    // business date. A night shift used to land in the next day's books.
    // All fuel sold: the forecourts' and the depot's loads (revenue = retail +
    // bulk). Comparing with the forecourts alone failed once the demo's depot
    // traded: the books were right, the check was short by the depot.
    const ops = Number(sql(`SELECT COALESCE(round(SUM(revenue)), 0) FROM v_site_performance
                             WHERE business_date BETWEEN date_trunc('month', current_date)::date AND current_date`));
    if (ops > 0) await shows('Books', 'fuel sales in the books = the forecourts\' and the depot\'s sales, by business day', await fmtIn(ops, 0, 0));
    else check('logic', 'Books', 'fuel sales in the books = the station screens\' sales (nothing sold this month yet)', true);
  } else check('logic', 'Profit & loss', 'received', false);

  await tab('Bank & mobile money');
  const accts = seen.get('/api/money/accounts') || [];
  for (const a of accts) {
    const db = Number(sql(`SELECT COALESCE(SUM(amount), 0) FROM fn_money_account_book('${a.id}')`));
    check('truth', 'Bank & mobile money', `${a.name}: balance is the database's`, near(a.bookBalance, db), `${a.bookBalance} vs ${db}`);
  }
}

// ---- Rules in force: the policy the checks read, as the screen shows it -------
{
  await open('/management-reports?tab=rules');
  const rules = seen.get('/api/v1/settings') || [];
  check('logic', 'Rules in force', 'rules received', rules.length > 0, `${rules.length}`);
  const [pct, lit, cashAlert] = sql(`SELECT p.shift_variance_pct, p.shift_variance_litres, p.cash_variance_alert
      FROM tenant_policy p JOIN staff s ON s.tenant_id = p.tenant_id JOIN tenant t ON t.id = p.tenant_id
     WHERE s.employee_no = 'HO01' AND t.is_active ORDER BY t.created_at LIMIT 1`).split('|').map(Number);
  const byKey = Object.fromEntries(rules.map((r) => [r.key, r]));
  check('truth', 'Rules in force', 'shift variance is the policy\'s', byKey.shift_variance_pct && near(parseFloat(byKey.shift_variance_pct.value), pct, 0.001), `${byKey.shift_variance_pct?.value} vs ${pct}`);
  check('truth', 'Rules in force', 'most litres a shift may lose is the policy\'s', byKey.shift_variance_litres && near(parseFloat(byKey.shift_variance_litres.value.replace(/,/g, '')), lit, 0.05), `${byKey.shift_variance_litres?.value} vs ${lit}`);
  check('truth', 'Rules in force', 'cash short alert is the policy\'s', byKey.cash_variance_alert && near(byKey.cash_variance_alert.amount, cashAlert), `${byKey.cash_variance_alert?.amount} vs ${cashAlert}`);
  for (const r of rules) {
    const row = page.locator(`[data-rule="${r.key}"]`);
    check('display', 'Rules in force', `${r.key} is drawn`, await row.count() === 1);
  }
  if (byKey.shift_variance_pct) await shows('Rules in force', 'shows the shift variance', byKey.shift_variance_pct.value);
  // An alert a rule raised opens that rule, marked.
  await open('/');
  const alerts = seen.get('/api/v1/dashboard/alerts') || [];
  const link = page.locator('[data-alert-rule]').first();
  if (!(await link.count())) check('logic', 'Rules in force', 'an alert links to its rule', true,
    `skipped: no alert a rule raised on the first page (${alerts.filter((x) => x.ruleKey).length} in all)`);
  else {
    const key = await link.getAttribute('data-alert-rule');
    check('truth', 'Dashboard', 'the alert\'s rule is one the policy shows', !!byKey[key], key);
    await link.click(); await settle();
    check('display', 'Rules in force', 'the alert opens its rule, marked', await page.locator(`[data-rule="${key}"][aria-current="true"]`).count() === 1, page.url());
  }
}

// ---- the business day is the site's, not the device's --------------------------
// The screens took the browser's clock and 06:00; CI's browser is on UTC, so for
// three hours a day it named the day before the server's (CI, 16 Dec 2026).
{
  await open('/');
  const shown = ((await page.getByText(/^Business day \d\d\/\d\d\/\d{4}$/).first().innerText().catch(() => '')) || '').match(/(\d\d)\/(\d\d)\/(\d{4})/);
  const said = shown ? `${shown[3]}-${shown[2]}-${shown[1]}` : '';
  const me = seen.get('/api/auth/me');
  const site = me?.siteId ?? sql(`SELECT id FROM site WHERE kind = 'STATION' ORDER BY created_at LIMIT 1`);
  const server = sql(`SELECT fn_business_date('${site}', now())`);
  check('truth', 'Top bar', `the business day is the site's (${server}), whatever the device's clock`, said === server,
    `${said || 'not shown'} vs ${server}; test runner on ${Intl.DateTimeFormat().resolvedOptions().timeZone}`);
}

// ---- a failed load says so, not "nothing recorded" -----------------------------
// Attendant shorts showed a green tick and "No shorts recorded" when its data
// failed to load; Deliveries and Payments said "none" too (audit, 15 Dec 2026).
for (const [route, key, screen, empty] of [
  ['/attendant-shorts', 'shortages', 'Attendant shorts', 'No shorts recorded'],
  ['/inventory/deliveries', 'deliveries', 'Deliveries', 'No deliveries found'],
  ['/payments', 'mobile-money', 'Payments', 'No mobile money or card takings'],
]) {
  const pattern = new RegExp(`/api/statements/${key}(\\?|$)`);
  await page.route(pattern, (r) => r.fulfill({ status: 500, contentType: 'application/json',
    body: JSON.stringify({ code: 'TEST_FAILURE', message: 'The test made this call fail.' }) }));
  await open(route);
  const err = await page.locator('[data-load-error]').count();
  const saysEmpty = await page.getByText(empty).count();
  check('display', screen, 'a failed load shows an error, not an empty list', err > 0 && saysEmpty === 0,
    `error shown ${err}, "${empty}" shown ${saysEmpty}`);
  await page.unroute(pattern);
}

// ---- long lists page instead of running on ----------------------------------
for (const [route, label] of [['/payments', 'Payments'], ['/books', 'Books'], ['/losses', 'Losses']]) {
  await page.goto(BASE + route, { waitUntil: 'domcontentloaded' });
  try { await page.waitForLoadState('networkidle', { timeout: 15000 }); } catch { /* polls */ }
  if (route === '/books') await page.getByRole('button', { name: /Journals/ }).first().click().catch(() => {});
  if (route === '/losses') await page.getByRole('button', { name: /Meter divergence/ }).first().click().catch(() => {});
  await page.waitForTimeout(1200);
  const rows = await page.locator('main table tbody tr').count();
  const pager = await page.getByText(/^Showing \d+ of \d+$/).count();
  check('display', label, 'a long list shows at most 50 rows, with Show more', rows <= 52 && (rows < 50 || pager > 0), `${rows} rows, pager ${pager}`);
}

{
  // The dashboard's alerts: the most urgent eight, the rest behind Show more.
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  try { await page.waitForLoadState('networkidle', { timeout: 15000 }); } catch { /* polls */ }
  await page.waitForTimeout(1200);
  const rows = await page.locator('#alerts .divide-y > div').count();
  const open = Number(sql(`SELECT count(*) FROM exception_flag WHERE resolved_at IS NULL`));
  const pager = await page.locator('#alerts').getByText(/^Showing \d+ of \d+$/).count();
  check('display', 'Dashboard', 'alerts: at most eight shown, the rest behind Show more',
    rows <= 8 && (open <= 8 || pager > 0), `${rows} shown of ${open} open, pager ${pager}`);
}

// ---- other roles: what each may see and do --------------------------------
for (const [who, ip] of [['AUD01', '10.30.0.2'], ['ACC01', '10.30.0.3']]) {
  const c2 = await browser.newContext({ viewport: { width: 1440, height: 900 }, extraHTTPHeaders: { 'X-Forwarded-For': ip } });
  const p2 = await c2.newPage();
  await p2.goto(BASE + '/sign-up-login-screen', { waitUntil: 'domcontentloaded' });
  await p2.fill('#email', who); await p2.fill('#password', PASSWORD); await p2.click('button[type="submit"]');
  await p2.waitForURL((u) => !u.pathname.startsWith('/sign-up-login-screen'), { timeout: 20000 });
  const at = async (route) => { await p2.goto(BASE + route, { waitUntil: 'domcontentloaded' });
    try { await p2.waitForLoadState('networkidle', { timeout: 15000 }); } catch { /* polls */ } await p2.waitForTimeout(800);
    return p2.locator('main').innerText(); };
  if (who === 'AUD01') {
    check('display', 'Suppliers', 'an auditor is offered no invoice or payment form', !(await at('/suppliers')).includes('Record an invoice'));
    check('display', 'Users', 'an auditor is offered no Create User', !(await at('/users')).includes('Create user'));
    check('display', 'Expenses', 'an auditor is offered no Add Expense', !(await at('/expenses')).includes('Add expense'));
    check('display', 'Books', 'an auditor is offered no Close month', !(await at('/books')).includes('Close month'));
  } else {
    let daily = await at('/full-reports');
    // At the start of a month this month is empty; the screen offers the month
    // before, and the demo's data ends last month.
    if (daily.includes('No closed shifts in this period') && await p2.locator('[data-last-month]').count()) {
      await p2.locator('[data-last-month]').click();
      try { await p2.waitForLoadState('networkidle', { timeout: 15000 }); } catch { /* polls */ } await p2.waitForTimeout(800);
      daily = await p2.locator('main').innerText();
    }
    check('display', 'Reports', 'a station accountant\'s daily statement has the month\'s days', !daily.includes('No closed shifts in this period'),
      daily.includes('No closed shifts in this period') ? 'empty' : '');
    const depotDebtor = sql(`SELECT c.name FROM credit_customer c JOIN site s ON s.id = c.site_id WHERE s.kind = 'DEPOT' ORDER BY c.name LIMIT 1`);
    check('display', 'Credit customers', 'a station accountant sees only the station\'s debtors', !(await at('/credit-customers')).includes(depotDebtor), depotDebtor);
  }
  await c2.close();
}

await browser.close();
const bad = results.filter((r) => !r.ok);
const md = ['# FCMS -- are the numbers right?', '',
  `${results.length - bad.length} of ${results.length} checks pass.`, '',
  '| | Kind | Screen | Check | Detail |', '|---|---|---|---|---|',
  ...results.map((r) => `| ${r.ok ? 'PASS' : '**FAIL**'} | ${r.area} | ${r.screen} | ${r.name} | ${r.detail.replace(/\|/g, '/').slice(0, 140)} |`)].join('\n');
fs.writeFileSync(path.join(OUT, 'VALUES.md'), md);
console.log(`\n${results.length - bad.length}/${results.length} value checks pass`);
process.exit(bad.length ? 1 : 0);
