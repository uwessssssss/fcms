// =============================================================================
// Every button on every screen, for every role -- a click-through before a demo.
//
// Each role signs in and opens every screen its sidebar offers, in a station
// day's order (supervisor, manager, accountant, depot, auditor, head office,
// administrator). On each screen it presses every visible button in turn and
// records what went wrong: a crash, a console error, a server error (5xx), a
// call to an address that does not exist (404), or error text on the page.
// After each press it puts the screen back (Escape, or opens it again).
//
// Buttons that end something for good, or for someone else, are listed and
// not pressed: sign out, switch a company off, delete, void, revoke, a
// temporary password, closing a month. Pressing them would change what the
// next role sees.
//
//   BASE=... API=... PASSWORD=... node clickall.mjs
// Writes out/CLICKALL.json and out/shots/clickall-*.png.
// =============================================================================
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const BASE = (process.env.BASE || 'http://localhost:3000').replace(/\/$/, '');
const PASSWORD = process.env.PASSWORD || 'Demo-2026!';
const OUT = path.resolve(process.env.OUT || 'out');
fs.mkdirSync(path.join(OUT, 'shots'), { recursive: true });
const USERS = (process.env.USERS || 'SUP01,MGR01,ACC01,DEP01,DSUP01,AUD01,HO01,SYSADMIN').split(',');
const MAX_PER_SCREEN = Number(process.env.MAX_PER_SCREEN || 40);
const SKIP = /sign ?out|log ?out|switch off|delete|remove|void|revoke|temporary password|reset password|first password|close (the )?month|close [a-z]+ 20\d\d|end (all )?sessions?/i;
const ERROR_TEXT = /Something went wrong|Application error|Unhandled Runtime Error|Cannot read properties|is not a function|undefined is not|Invalid Date|\[object Object\]|\bNaN\b/;
const safe = (s) => s.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 60) || 'home';

const report = [];
const settle = async (page) => { try { await page.waitForLoadState('networkidle', { timeout: 8000 }); } catch { /* polls */ } await page.waitForTimeout(400); };

async function signIn(page, user) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await page.goto(BASE + '/sign-up-login-screen', { waitUntil: 'domcontentloaded' });
      await page.fill('#email', user);
      await page.fill('#password', PASSWORD);
      await page.click('button[type="submit"]');
      await page.waitForURL((u) => !u.pathname.startsWith('/sign-up-login-screen'), { timeout: 20000 });
      await settle(page);
      return true;
    } catch { /* once more */ }
  }
  return false;
}

async function runRole(browser, user, idx) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, extraHTTPHeaders: { 'X-Forwarded-For': `10.70.${idx}.1` } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  let pending = [];   // faults since the last mark
  page.on('pageerror', (e) => pending.push(`crash: ${e.message.slice(0, 160)}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|favicon|403|409|422|400/.test(m.text())) pending.push(`console: ${m.text().slice(0, 160)}`); });
  page.on('response', (r) => {
    const u = r.url();
    if (!/\/api\//.test(u)) return;
    if (r.status() >= 500) pending.push(`server ${r.status()}: ${r.request().method()} ${new URL(u).pathname}`);
    if (r.status() === 404) pending.push(`404: ${r.request().method()} ${new URL(u).pathname}`);
  });
  const role = { user, signedIn: false, screens: [] };
  report.push(role);
  if (!(await signIn(page, user))) { console.log(`FAIL  ${user}: could not sign in`); await ctx.close(); return; }
  role.signedIn = true;
  const routes = await page.$$eval('aside a[href^="/"], nav a[href^="/"]', (as) => [...new Set(as.map((a) => a.getAttribute('href')))]);
  for (const route of routes) {
    const screen = { route, opened: false, pressed: 0, skipped: [], faults: [], onOpen: [] };
    role.screens.push(screen);
    const open = async () => { await page.goto(BASE + route, { waitUntil: 'domcontentloaded' }); await settle(page); };
    pending = [];
    try { await open(); } catch (e) { screen.faults.push(`open: ${e.message.split('\n')[0]}`); continue; }
    screen.opened = true;
    const bodyText = await page.locator('main').innerText().catch(() => '');
    const bad = bodyText.match(ERROR_TEXT);
    if (bad) pending.push(`on screen: "${bad[0]}"`);
    screen.onOpen = pending; pending = [];
    await page.screenshot({ path: path.join(OUT, `shots/clickall-${safe(user)}-${safe(route)}.png`), fullPage: true }).catch(() => {});
    const labels = await page.$$eval('main button', (bs) => bs
      .filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !b.disabled; })
      .map((b) => (b.getAttribute('aria-label') || b.innerText || b.title || '').trim().replace(/\s+/g, ' ').slice(0, 60)));
    const seen = new Set();
    let n = 0;
    for (let i = 0; i < labels.length && n < MAX_PER_SCREEN; i++) {
      const label = labels[i];
      const key = label || `#${i}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (SKIP.test(label)) { screen.skipped.push(label); continue; }
      const btn = page.locator('main button').nth(i);
      pending = [];
      const before = page.url();
      try {
        if (!(await btn.isVisible()) || !(await btn.isEnabled())) continue;
        try {
          await btn.click({ timeout: 2500 });
        } catch {
          // something from the last press still covers it: open the screen again
          await open();
          await page.locator('main button').nth(i).click({ timeout: 2500 });
        }
        n++;
        await page.waitForTimeout(450);
        const now = await page.locator('main').innerText().catch(() => '');
        const err = now.match(ERROR_TEXT);
        if (err && !bodyText.includes(err[0])) pending.push(`on screen after: "${err[0]}"`);
      } catch (e) {
        pending.push(`could not press: ${e.message.split('\n')[0].slice(0, 120)}`);
      }
      if (pending.length) {
        screen.faults.push({ button: label || `(no label #${i})`, what: [...new Set(pending)] });
        await page.screenshot({ path: path.join(OUT, `shots/clickall-fault-${safe(user)}-${safe(route)}-${safe(label || String(i))}.png`), fullPage: true }).catch(() => {});
      }
      // put the screen back
      await page.keyboard.press('Escape').catch(() => {});
      if (page.url() !== before || n % 6 === 0) { try { await open(); } catch { /* next */ } }
    }
    screen.pressed = n;
    const f = screen.faults.length + screen.onOpen.length;
    console.log(`${f ? 'FAIL' : 'PASS'}  ${user} ${route}: ${n} pressed${screen.skipped.length ? `, ${screen.skipped.length} not pressed` : ''}${f ? ` -- ${JSON.stringify([...screen.onOpen, ...screen.faults]).slice(0, 400)}` : ''}`);
  }
  await ctx.close();
}

// A station day needs an open shift: without one, Shift operations and Shift
// closure show only the opening form. OPEN_SHIFT=1 opens one through the API.
if (process.env.OPEN_SHIFT === '1') {
  const { execFileSync } = await import('node:child_process');
  const sql = (q) => execFileSync('psql', ['-d', process.env.PGDATABASE || 'fcms', '-X', '-At', '-F', '|', '-c', q], { encoding: 'utf8' }).trim();
  const API = (process.env.API || 'http://localhost:5000').replace(/\/$/, '');
  const login = await fetch(`${API}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.71.0.1' }, body: JSON.stringify({ employeeNo: 'SUP01', password: PASSWORD }) });
  const me = await login.json();
  const site = me.siteId;
  if (me.token && !sql(`SELECT id FROM shift WHERE site_id = '${site}' AND state = 'OPEN' LIMIT 1`)) {
    const free = sql(`SELECT d::date || '|' || l FROM generate_series(fn_business_date('${site}', now()), fn_business_date('${site}', now()) + 5, interval '1 day') d,
                             unnest(ARRAY['DAY','MID','NIGHT']) l
                       WHERE NOT EXISTS (SELECT 1 FROM shift WHERE site_id = '${site}' AND business_date = d::date AND label = l)
                       ORDER BY d, l LIMIT 1`).split('|');
    const tanks = sql(`SELECT id FROM tank WHERE site_id = '${site}' AND is_active ORDER BY code`).split('\n');
    const dip = (t) => Number(sql(`SELECT round(product_litres, 1) FROM dip_reading WHERE tank_id = '${t}' ORDER BY captured_at DESC, id DESC LIMIT 1`));
    const nz = sql(`SELECT id FROM nozzle WHERE site_id = '${site}' AND is_active ORDER BY code LIMIT 3`).split('\n');
    const att = sql(`SELECT id FROM staff WHERE site_id = '${site}' AND role = 'ATTENDANT' AND is_active ORDER BY employee_no LIMIT 3`).split('\n');
    const r = await fetch(`${API}/api/shifts/open`, { method: 'POST', headers: { Authorization: 'Bearer ' + me.token, 'Content-Type': 'application/json', 'X-Forwarded-For': '10.71.0.1' },
      body: JSON.stringify({ label: free[1], businessDate: free[0], openingDips: tanks.map((t) => ({ tankId: t, productLitres: dip(t), waterLitres: 0 })),
        roster: nz.map((n, i) => ({ nozzleId: n, attendantId: att[i], volumeTotalizer: null, electronicTotalizer: null, photoUrl: null })) }) });
    console.log(`NOTE  a shift was opened for the click-through: ${r.status}`);
  }
}

const browser = await chromium.launch();
try {
  // Two at a time: a station day's order, without taking all night.
  for (let i = 0; i < USERS.length; i += 2) {
    await Promise.all(USERS.slice(i, i + 2).map((u, j) => runRole(browser, u, i + j)));
  }
} finally {
  await browser.close();
}
fs.writeFileSync(path.join(OUT, 'CLICKALL.json'), JSON.stringify(report, null, 2));
const screens = report.flatMap((r) => r.screens);
const pressed = screens.reduce((s, x) => s + x.pressed, 0);
const faulty = screens.filter((x) => x.faults.length || x.onOpen.length);
console.log(`\nCLICKALL: ${report.filter((r) => r.signedIn).length}/${report.length} roles signed in, ${screens.length} screens opened, ${pressed} buttons pressed, ${faulty.length} screens with faults`);
process.exit(0);   // a report, not a gate
