// =============================================================================
// FCMS -- every screen speaks the company's currency.
//
//   BASE=... PASSWORD=... PGHOST=... PGPORT=... PGUSER=... node currency.mjs
//
// The demo company trades in Uganda shillings. This switches it to Kenya
// shillings for the length of the test, signs in as head office and as a
// station manager, and walks every money screen: none may still say UGX, and
// the money screens must say KES. The company is put back afterwards, pass or
// fail. A company is created in one currency; FCMS runs anywhere in East
// Africa, so no screen may assume Uganda.
// =============================================================================
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const BASE = (process.env.BASE || 'http://localhost:3000').replace(/\/$/, '');
const PASSWORD = process.env.PASSWORD || 'Demo-2026!';
const sql = (q) => execFileSync('psql', ['-d', process.env.PGDATABASE || 'fcms', '-X', '-At', '-c', q],
  { encoding: 'utf8', env: { ...process.env, PGTZ: 'Africa/Kampala' } }).trim();

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  currency: ${name}${detail ? ' -- ' + detail : ''}`);
};

// Money screens: each shows amounts, so each must carry the company's currency.
const MONEY = ['/', '/site-operations-detail', '/payments', '/expenses', '/credit-customers',
  '/attendant-shorts', '/other-income', '/other-stocks', '/products', '/inventory/deliveries',
  '/books', '/losses', '/management-reports', '/full-reports', '/reports', '/shift-closure/reports'];

// The demo company only: the flow test may have created others.
// The demo company: active, and the first made (another company may also have an HO01).
const demo = sql(`SELECT t.id FROM tenant t JOIN staff s ON s.tenant_id = t.id WHERE s.employee_no = 'HO01' AND t.is_active ORDER BY t.created_at LIMIT 1`);
const was = sql(`SELECT base_currency FROM tenant WHERE id = '${demo}'`);
sql(`UPDATE tenant SET base_currency = 'KES' WHERE id = '${demo}'`);
const browser = await chromium.launch();
try {
  for (const [who, ip] of [['HO01', '10.60.0.1'], ['MGR01', '10.60.0.2']]) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, extraHTTPHeaders: { 'X-Forwarded-For': ip } });
    const page = await ctx.newPage();
    await page.goto(BASE + '/sign-up-login-screen', { waitUntil: 'domcontentloaded' });
    await page.fill('#email', who); await page.fill('#password', PASSWORD); await page.click('button[type="submit"]');
    await page.waitForURL((u) => !u.pathname.startsWith('/sign-up-login-screen'), { timeout: 20000 });
    for (const route of MONEY) {
      await page.goto(BASE + route, { waitUntil: 'domcontentloaded' });
      try { await page.waitForLoadState('networkidle', { timeout: 15000 }); } catch { /* polls */ }
      await page.waitForTimeout(800);
      const text = await page.locator('main').innerText().catch(() => '');
      const ugx = (text.match(/.{0,30}UGX.{0,20}/) || [''])[0].replace(/\s+/g, ' ');
      check(`${who} ${route}: no UGX left`, !text.includes('UGX'), ugx);
      if (/\d/.test(text) && route !== '/shift-closure/reports')
        check(`${who} ${route}: says KES`, text.includes('KES'));
    }
    await ctx.close();
  }
} finally {
  sql(`UPDATE tenant SET base_currency = '${was.replace(/'/g, '')}' WHERE id = '${demo}'`);
  await browser.close();
}
console.log(`\n${pass}/${pass + fail} currency checks pass`);
process.exit(fail ? 1 : 0);
