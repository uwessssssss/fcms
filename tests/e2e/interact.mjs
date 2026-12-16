// =============================================================================
// FCMS -- every number answers "why?" in one tap.
//
//   BASE=... PASSWORD=... PGHOST=... PGPORT=... PGUSER=... node interact.mjs
//
// Clicks through as a person would: a dashboard figure opens what is behind
// it; an alert opens its shift, customer, delivery or tank; a row opens its
// record and Esc closes it; a column sorts. A station manager's dashboard
// holds only their own site.
// =============================================================================
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const BASE = (process.env.BASE || 'http://localhost:3000').replace(/\/$/, '');
const PASSWORD = process.env.PASSWORD || 'Demo-2026!';
const OUT = process.env.OUT || 'out-interact';
const API = (process.env.API || 'http://localhost:5000').replace(/\/$/, '');
fs.mkdirSync(OUT, { recursive: true });
const sql = (q) => execFileSync('psql', ['-d', process.env.PGDATABASE || 'fcms', '-X', '-At', '-c', q],
  { encoding: 'utf8', env: { ...process.env, PGTZ: 'Africa/Kampala' } }).trim();

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  interact: ${name}${detail ? ' -- ' + detail : ''}`);
};

const browser = await chromium.launch();
// Sign-in has twice hung in CI with nothing on screen. Each attempt records
// what the login request answered; a hang is retried once and both answers
// are printed, so the next one names its cause instead of ending the run.
async function signIn(who, ip, viewport = { width: 1440, height: 900 }) {
  const seen = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    const ctx = await browser.newContext({ viewport, extraHTTPHeaders: { 'X-Forwarded-For': ip } });
    const page = await ctx.newPage();
    page.on('response', (r) => { if (/\/auth\/login/.test(r.url())) seen.push(`attempt ${attempt}: ${r.status()}`); });
    page.on('requestfailed', (r) => { if (/\/auth\/login/.test(r.url())) seen.push(`attempt ${attempt}: failed ${r.failure()?.errorText}`); });
    try {
      await page.goto(BASE + '/sign-up-login-screen', { waitUntil: 'domcontentloaded' });
      // With two companies on the server the screen asks which one (1020),
      // as it would anyone: these people are the demo company's.
      await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined);
      if (await page.locator('#company').count()) {
        await page.fill('#company', sql(`SELECT sign_in_code FROM tenant WHERE is_active ORDER BY created_at LIMIT 1`));
      }
      await page.fill('#email', who); await page.fill('#password', PASSWORD); await page.click('button[type="submit"]');
      await page.waitForURL((u) => !u.pathname.startsWith('/sign-up-login-screen'), { timeout: 20000 });
      if (attempt > 1) console.log(`NOTE  ${who} signed in on the second try; login answered: ${seen.join('; ') || 'nothing'}`);
      return { ctx, page };
    } catch (e) {
      const said = (await page.locator('main, body').first().innerText().catch(() => '')).slice(0, 120).replace(/\s+/g, ' ');
      seen.push(`attempt ${attempt}: no navigation; screen: "${said}"`);
      await ctx.close();
    }
  }
  throw new Error(`${who} could not sign in -- ${seen.join('; ')}`);
}
const settle = async (page) => {
  try { await page.waitForLoadState('networkidle', { timeout: 15000 }); } catch { /* polls */ }
  await page.waitForTimeout(700);
};
const go = async (page, route) => { await page.goto(BASE + route, { waitUntil: 'domcontentloaded' }); await settle(page); };

try {
  // ---- 1. figures and alerts lead to their cause ----------------------------
  {
    const { ctx, page } = await signIn('HO01', '10.70.0.1');
    await go(page, '/');
    await page.getByRole('link', { name: /^Revenue today/ }).click();
    await settle(page);
    check('the revenue figure opens the shifts behind it', page.url().includes('/shift-closure/reports'), page.url());

    await go(page, '/');
    await page.getByRole('link', { name: /^Tanks to order/ }).click();
    await settle(page);
    check('the low-tanks figure opens the tanks', page.url().includes('/inventory/tanks'), page.url());

    // An alert raised in a shift opens that shift.
    await go(page, '/');
    const shiftAlert = page.locator('#alerts [data-opens]').first();
    const alertsThatOpen = await page.locator('#alerts [data-opens]').count();
    check('every alert on screen opens something', alertsThatOpen > 0 && alertsThatOpen === await page.locator('#alerts .divide-y > div').count(),
      `${alertsThatOpen} open of ${await page.locator('#alerts .divide-y > div').count()}`);
    if (alertsThatOpen) {
      await shiftAlert.click();
      await settle(page);
      const url = page.url();
      const opened = url.includes('/shift-closure/reports?shift=') ? await page.locator('[data-shift-view]').count()
                   : url.includes('/credit-customers?customer=') ? await page.getByText(/^Statement - /).count()
                   : url.includes('/inventory/deliveries?delivery=') ? await page.locator('[data-drawer]').count()
                   : url.includes('/inventory/tanks?tank=') ? await page.locator('[data-linked]').count() : 0;
      check('an alert opens its record, not just a screen', opened > 0, url.replace(BASE, ''));
      await page.screenshot({ path: `${OUT}/alert-opened.png` });
    }

    // A customer link opens that customer's statement.
    const cust = sql(`SELECT id FROM credit_customer WHERE is_active ORDER BY code LIMIT 1`);
    const custName = sql(`SELECT name FROM credit_customer WHERE id = '${cust}'`);
    await go(page, `/credit-customers?customer=${cust}`);
    check('a link to a customer opens their statement', await page.getByText(`Statement - ${custName}`).count() > 0, custName);
    // The statement is dated by the station's day, line by line (900).
    {
      const stmt = page.locator('table', { has: page.locator('th', { hasText: 'Reference' }) }).first();
      await stmt.locator('tbody tr').first().waitFor({ timeout: 8000 }).catch(() => undefined);
      const shown = (await stmt.locator('tbody tr td:first-child').allInnerTexts()).map((t) => t.trim().slice(0, 10)).filter((t) => /^\d{4}-\d{2}-\d{2}$/.test(t));
      const [lo, hi] = [shown[0], shown[shown.length - 1]];
      const db = lo ? sql(`SELECT string_agg(business_date::text, ',' ORDER BY business_date, at, kind) FROM v_credit_statement
          WHERE customer_id = '${cust}' AND business_date BETWEEN '${lo}' AND '${hi}'`).split(',') : [];
      check('a customer statement is dated by business date, line by line',
        shown.length > 0 && shown.join(',') === db.join(','), `screen ${shown.length} lines ${lo}..${hi}, database ${db.length}`);
    }
    // A payment on the statement opens the payment: what it paid off, oldest first,
    // as the account settles it -- the same sales, line for line, as the database.
    {
      const payLine = page.locator('tr[data-opens][title="Open this payment"]').first();
      await payLine.waitFor({ timeout: 6000 }).catch(() => undefined);
      if (await payLine.count()) {
        await payLine.locator('td').first().click();
        const drawer = page.locator('[data-payment]');
        await drawer.waitFor({ timeout: 10000 }).catch(() => undefined);
        const pid = await drawer.getAttribute('data-payment').catch(() => null);
        check('a payment on a customer statement opens the payment', !!pid);
        if (pid) {
          const want = Number(sql(`WITH charges AS (
              SELECT s.credit_sale_id AS id, s.amount, SUM(s.amount) OVER (ORDER BY s.recorded_at, s.credit_sale_id) AS bt
                FROM v_credit_sale_settlement s WHERE s.customer_id = '${cust}'),
            r AS (SELECT p.id, p.amount, SUM(p.amount) OVER (ORDER BY p.received_at, p.id) AS pt
                    FROM credit_payment p WHERE p.customer_id = '${cust}')
            SELECT count(*) FROM charges c, r WHERE r.id = '${pid}'
               AND LEAST(r.pt, c.bt) > GREATEST(r.pt - r.amount, c.bt - c.amount)`));
          const got = await drawer.locator('[data-payment-applied] tbody tr').count();
          check('the payment lists the sales it paid off, as the database settles them', got === want, `screen ${got}, database ${want}`);
          await page.screenshot({ path: `${OUT}/payment.png`, fullPage: true });
          // A link to the payment opens it directly.
          await go(page, `/credit-customers?customer=${cust}&payment=${pid}`);
          await page.locator(`[data-payment="${pid}"]`).waitFor({ timeout: 10000 }).catch(() => undefined);
          check('a link to a payment opens it', await page.locator(`[data-payment="${pid}"]`).count() > 0);
          const sale = page.locator('[data-payment-applied] tbody tr[data-opens]').first();
          if (await sale.count()) {
            await sale.locator('td').first().click();
            await settle(page);
            check('a sale a payment paid off opens its shift or load', /\/shift-closure\/reports\?shift=|\/depot\?load=/.test(page.url()), page.url().replace(BASE, ''));
          }
          await go(page, `/credit-customers?customer=${cust}`);
        }
      } else check('a payment on a customer statement opens the payment', false, 'no payment line in the statement');
    }
    // The depot's own stock limits sit beside the station's, empty until head office sets them.
    {
      await go(page, '/administration');
      const f = page.locator('input[data-policy="depotVarianceLitres"]');
      await f.waitFor({ timeout: 8000 }).catch(() => undefined);
      const ph = await f.getAttribute('placeholder').catch(() => null);
      const db = sql(`SELECT COALESCE(depot_variance_litres::text, '') FROM tenant_policy LIMIT 1`);
      check('head office can set the depot\'s own stock limit; empty means the station\'s', !!ph && /As the station/.test(ph) && (await f.inputValue()) === db,
        `placeholder ${ph}, value "${await f.inputValue().catch(() => '')}", database "${db}"`);
      await go(page, `/credit-customers?customer=${cust}`);
    }
    // A purchase on the statement opens the shift it was sold in.
    {
      const line = page.locator('tr[data-opens][title="Open the shift this was sold in"]').first();
      await line.waitFor({ timeout: 6000 }).catch(() => undefined);
      if (!(await line.count())) {
        // Nothing bought in the last 30 days: last month is one tap.
        await page.locator('[data-stmt-period="last-month"]').click().catch(() => undefined);
        await line.waitFor({ timeout: 6000 }).catch(() => undefined);
      }
      if (await line.count()) {
        await line.locator('td').first().click();
        await settle(page);
        check('a purchase on a customer statement opens its shift', page.url().includes('/shift-closure/reports?shift='), page.url().replace(BASE, ''));
      } else check('a purchase on a customer statement opens its shift', false, 'no purchase lines in the statement');
    }

    // A delivery row opens the delivery; Esc closes it.
    await go(page, '/inventory/deliveries');
    const delRow = page.locator('main table tbody tr[data-opens]').first();
    if (await delRow.count()) {
      await delRow.click();
      await page.waitForTimeout(400);
      check('a delivery row opens the delivery', await page.locator('[data-drawer]').count() === 1);
      await page.screenshot({ path: `${OUT}/delivery-opened.png` });
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
      check('Esc closes it', await page.locator('[data-drawer]').count() === 0);
    } else check('a delivery row opens the delivery', false, 'no delivery rows');

    // A tank link marks the tank.
    const tank = sql(`SELECT t.id FROM tank t JOIN site s ON s.id = t.site_id WHERE t.is_active AND s.kind = 'STATION' ORDER BY t.code LIMIT 1`);
    await go(page, `/inventory/tanks?tank=${tank}`);
    check('a link to a tank marks it', await page.locator(`#tank-${tank}[data-linked]`).count() === 1);
    await ctx.close();
  }

  // ---- 2. tables sort and rows open ---------------------------------------------
  {
    const { ctx, page } = await signIn('HO01', '10.70.0.3');
    const num = (t) => { const m = String(t).replace(/,/g, '').match(/-?\d+(\.\d+)?/); return m ? Number(m[0]) : NaN; };
    // Click a figure's header: largest first, then turned round.
    // A list screen opens on this month; on the 1st, or on demo data that ends
    // last month, that is empty. Reach back with the screen's own From date.
    async function widen() {
      if (await page.locator('main table tbody tr').count() >= 3) return;
      const from = page.getByLabel('From', { exact: true }).first();
      if (!(await from.count())) return;
      await from.fill(new Date(Date.now() - 120 * 86400000).toISOString().slice(0, 10));
      await settle(page);
    }
    async function sortsBy(route, label) {
      await go(page, route);
      await widen();
      // The table that holds this column: a screen may have several.
      const table = page.locator('main table', { has: page.locator(`button[data-sort="${label}"]`) }).first();
      const heads = await table.locator('thead th').allInnerTexts();
      const idx = heads.findIndex((h) => h.replace(/[\u25B2\u25BC\u21C5]/g, '').trim() === label);
      if (idx < 0) return check(`${route}: "${label}" sorts`, false, 'no such column');
      const read = async () => (await table.locator(`tbody tr td:nth-child(${idx + 1})`).allInnerTexts())
        .slice(0, 12).map(num).filter((x) => !Number.isNaN(x));
      await page.locator(`main button[data-sort="${label}"]`).first().click();
      await page.waitForTimeout(250);
      const down = await read();
      await page.locator(`main button[data-sort="${label}"]`).first().click();
      await page.waitForTimeout(250);
      const up = await read();
      const isDown = down.every((v, i) => i === 0 || down[i - 1] >= v);
      const isUp = up.every((v, i) => i === 0 || up[i - 1] <= v);
      const ok = down.length > 1 && isDown && isUp;
      check(`${route}: "${label}" sorts largest first, then smallest`, ok,
        ok ? '' : `column ${idx + 1} of [${heads.join(' | ')}], ${await table.locator('tbody tr').count()} rows; down [${down.join(', ')}] up [${up.join(', ')}]`);
      if (!ok) await page.screenshot({ path: `${OUT}/sort-fail-${label.replace(/\W+/g, '')}.png`, fullPage: true });
    }
    await sortsBy('/expenses', 'Amount');
    await sortsBy('/payments', 'Amount');
    await sortsBy('/attendant-shorts', 'Short');
    await sortsBy('/inventory/deliveries', 'Qty @ 20°C');
    await sortsBy('/credit-customers', 'Credit limit');   // balances read 'paid ahead' when negative
    // The depot's loads, over the last 30 days (?from= is how links arrive).
    await sortsBy(`/depot?from=${sql(`SELECT (current_date - 30)::text`)}`, 'Litres');
    await sortsBy('/suppliers', 'Owed');

    // A row opens its record; Enter does the same from the keyboard.
    for (const route of ['/expenses', '/payments', '/attendant-shorts', '/other-income', '/products', '/pump-attendants']) {
      await go(page, route);
      await widen();
      const row = page.locator('main table tbody tr[data-opens]').first();
      if (!(await row.count())) { check(`${route}: a row opens its record`, false, 'no rows that open'); continue; }
      await row.locator('td').first().click();
      await page.waitForTimeout(300);
      const opened = await page.locator('[data-drawer]').count() === 1;
      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);
      await row.focus();
      await page.keyboard.press('Enter');
      await page.waitForTimeout(300);
      const byKey = await page.locator('[data-drawer]').count() === 1;
      check(`${route}: a row opens its record, by click and by Enter`, opened && byKey, `click ${opened}, Enter ${byKey}`);
      if (route === '/attendant-shorts') await page.screenshot({ path: `${OUT}/short-opened.png` });
      await page.keyboard.press('Escape');
    }
    await ctx.close();
  }

  // ---- the same on a phone: the record opens as a sheet ----------------------------
  {
    const { ctx, page } = await signIn('HO01', '10.70.0.4', { width: 390, height: 844 });
    await go(page, '/expenses');
    const row = page.locator('main table tbody tr[data-opens]').first();
    if (await row.count()) {
      await row.locator('td').first().click();
      await page.waitForTimeout(300);
      const box = await page.locator('[data-drawer] [role="dialog"]').boundingBox();
      check('on a phone a record opens as a sheet from the bottom', !!box && box.width >= 380 && box.y > 50, box ? `${box.width}x${box.height} at ${box.y}` : 'none');
      await page.screenshot({ path: `${OUT}/phone-sheet.png` });
    }
    await ctx.close();
  }

  // ---- 3. charts drill down to the shifts behind them --------------------------
  {
    const { ctx, page } = await signIn('HO01', '10.70.0.1');
    await go(page, '/');
    const chart = page.locator('.recharts-wrapper').first();
    if (await chart.count()) {
      // Below the fold on a laptop screen: a click at its coordinates hit nothing.
      await chart.scrollIntoViewIfNeeded();
      const b = await chart.boundingBox();
      await page.mouse.move(b.x + b.width * 0.7, b.y + b.height * 0.5);
      await page.mouse.click(b.x + b.width * 0.7, b.y + b.height * 0.5);
      await settle(page);
      check('a day on the revenue chart opens that day\'s shifts', /\/shift-closure\/reports\?date=\d{4}-\d{2}-\d{2}/.test(page.url()), page.url().replace(BASE, ''));
      await page.locator('[data-only-date]').waitFor({ timeout: 8000 }).catch(() => undefined);
      const note = await page.locator('[data-only-date]').count();
      check('the day is said, with a way back to every day', note > 0 && await page.getByRole('button', { name: 'Show every day' }).count() > 0);
      await page.screenshot({ path: `${OUT}/chart-day.png` });
    } else check('the dashboard draws its revenue chart', false);

    // A shift opened shows the dips and meters that explain its figures.
    const shift = sql(`SELECT id FROM shift WHERE state = 'APPROVED' ORDER BY closed_at DESC NULLS LAST LIMIT 1`);
    await go(page, `/shift-closure/reports?shift=${shift}`);
    await page.locator('[data-shift-tanks]').waitFor({ timeout: 8000 }).catch(() => undefined);
    check('an opened shift shows its tank dips', await page.locator('[data-shift-tanks] tbody tr').count() > 0);
    check('an opened shift shows both meters per nozzle', await page.locator('[data-shift-meters] tbody tr').count() > 0);
    // Its money too: each attendant's statement, as the close made it.
    const stmts = await page.locator('[data-shift-cash] [data-statement]').count();
    const dbCashUps = Number(sql(`SELECT count(*) FROM cash_up WHERE shift_id = '${shift}'`));
    check('an opened shift shows each attendant\'s statement', stmts > 0 && stmts === dbCashUps, `${stmts} on screen, ${dbCashUps} in the database`);
    await page.screenshot({ path: `${OUT}/shift-dips-meters.png`, fullPage: true });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    check('Esc closes the opened shift', await page.locator('[data-shift-view]').count() === 0);

    // The dips and meters come before the payments: they explain the figures.
    await go(page, `/shift-closure/reports?shift=${shift}`);
    await page.locator('[data-shift-tanks]').waitFor({ timeout: 8000 }).catch(() => undefined);
    const yTanks = (await page.locator('[data-shift-tanks]').boundingBox())?.y ?? 1e9;
    const paid = page.getByRole('heading', { name: 'How it was paid' });
    const yPaid = (await paid.count()) ? (await paid.boundingBox())?.y ?? -1 : 1e9;
    check('an opened shift shows its dips and meters before its payments', yTanks < yPaid, `tanks at ${Math.round(yTanks)}, payments at ${Math.round(yPaid)}`);
    await page.keyboard.press('Escape');

    // A fuel bar opens that fuel, shift by shift; its litres are the database's.
    await go(page, '/');
    // The fuel chart is today's; on a day with nothing closed yet it says so,
    // and the fuel table is opened by its link instead.
    const fuelCard = page.locator('.card', { has: page.getByRole('heading', { name: 'Volume by fuel grade' }) });
    const bars = fuelCard.locator('.recharts-wrapper');
    if (!(await bars.count())) {
      const last = sql(`SELECT business_date || '|' || (SELECT p.code FROM product p WHERE p.is_wet_stock ORDER BY p.code LIMIT 1)
                          FROM shift WHERE state = 'APPROVED' ORDER BY business_date DESC LIMIT 1`).split('|');
      await go(page, `/shift-closure/reports?date=${last[0]}&grade=${last[1]}`);
    } else {
      // On the bar itself: recharts reports the bar under the pointer.
      const bar = fuelCard.locator('.recharts-bar-rectangle path, .recharts-rectangle').first();
      await bar.scrollIntoViewIfNeeded().catch(() => undefined);
      const bb = await bar.boundingBox();
      if (bb) {
        await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
        await page.waitForTimeout(150);
        await page.mouse.click(bb.x + bb.width / 2, bb.y + bb.height / 2);
      }
      await settle(page);
    }
    {
      const m = page.url().match(/[?&]grade=([A-Z0-9_]+)/);
      check('a fuel opens shift by shift, from its bar or its link', !!m && page.url().includes('date='), page.url().replace(BASE, ''));
      if (m) {
        const g = m[1], d = page.url().match(/date=(\d{4}-\d{2}-\d{2})/)?.[1];
        await page.locator(`[data-grade-table="${g}"]`).waitFor({ timeout: 8000 }).catch(() => undefined);
        const foot = await page.locator(`[data-grade-table="${g}"] tfoot td`).allInnerTexts();
        const shown = foot.length > 1 ? Number(foot[1].replace(/[^0-9.-]/g, '')) : NaN;
        const db = Number(sql(`SELECT COALESCE(round(SUM(md.litres), 1), 0) FROM meter_event me
            JOIN metered_disposition md ON md.meter_event_id = me.id AND md.kind = 'SALE'
            JOIN tank t ON t.id = me.tank_id JOIN product p ON p.id = t.product_id
            JOIN shift s ON s.id = me.shift_id
           WHERE p.code = '${g}' AND s.business_date = '${d}' AND s.state <> 'OPEN'`));
        check(`${g} litres on ${d} are the database's`, Math.abs(shown - db) < 0.05, `screen ${shown}, database ${db}`);
        await page.screenshot({ path: `${OUT}/grade-table.png`, fullPage: true });
      }
    }

    // A day of losses opens that day's shifts.
    await go(page, '/losses');
    const lossRow = page.locator('tbody tr[data-opens]').first();
    if (await lossRow.count()) {
      await lossRow.locator('td').first().click();
      await settle(page);
      check('a day of losses opens that day\'s shifts', page.url().includes('/shift-closure/reports?date='), page.url().replace(BASE, ''));
    } else check('the losses screen has rows to open', false);
    await ctx.close();
  }

  // ---- 4. a word the reader may not know explains itself ----------------------
  {
    const { ctx, page } = await signIn('HO01', '10.70.0.1', { width: 390, height: 844 });
    await go(page, '/losses');
    const term = page.locator('[data-term="book"] button').first();
    if (await term.count()) {
      await term.click();
      const tip = page.locator('[data-term-open]');
      const text = (await tip.count()) ? await tip.innerText() : '';
      check('tapping "Book" says what book stock is, on a phone', /should hold/.test(text), text.slice(0, 60));
      const box = (await tip.count()) ? await tip.boundingBox() : null;
      check('the explanation fits on a phone screen', !!box && box.x >= 0 && box.x + box.width <= 392, box ? `${Math.round(box.x)}+${Math.round(box.width)}` : 'none');
      await page.screenshot({ path: `${OUT}/term-phone.png` });
      await page.keyboard.press('Escape');
      check('Esc closes the explanation', await page.locator('[data-term-open]').count() === 0);
      // Tapping the word does not open the row it sits above.
      check('the word does not navigate away', page.url().includes('/losses'), page.url().replace(BASE, ''));
    } else check('the losses screen explains its words', false);
    await ctx.close();
  }

  // ---- 6. the books drill down: figure -> ledger -> the record behind it ------------
  {
    const { ctx, page } = await signIn('HO01', '10.70.0.6');
    const num = (t) => { const m = String(t).replace(/,/g, '').match(/-?\d+(\.\d+)?/); return m ? Number(m[0]) : NaN; };
    // The transporters' account: each line is a truck that delivered short.
    await go(page, '/books?account=1180');
    const ledgerRow = page.locator('main table tbody tr[data-opens]').first();
    await ledgerRow.waitFor({ timeout: 6000 }).catch(() => undefined);
    if (!(await ledgerRow.count())) {
      // The ledger opens on this month; the demo's trucks may be last month's.
      await page.locator('main input[type="date"]').first().fill(new Date(Date.now() - 120 * 86400000).toISOString().slice(0, 10));
      await ledgerRow.waitFor({ timeout: 8000 }).catch(() => undefined);
    }
    if (await ledgerRow.count()) {
      await ledgerRow.locator('td').first().click();
      await settle(page);
      check('a ledger line opens the delivery behind it', /\/inventory\/deliveries\?delivery=/.test(page.url()), page.url().replace(BASE, ''));
      await page.locator('[role="dialog"]').first().waitFor({ timeout: 8000 }).catch(() => undefined);
      check('and the delivery opens, from whatever month it was in', await page.locator('[role="dialog"]').count() > 0);
    } else check('the transporters\' account has lines', false);

    // The profit and loss: a line opens its account's ledger.
    await go(page, '/books?tab=pl');
    const plLine = page.locator('main [data-opens][aria-label*="open its ledger"]').first();
    await plLine.waitFor({ timeout: 10000 }).catch(() => undefined);
    if (await plLine.count()) {
      const label = (await plLine.getAttribute('aria-label')) ?? '';
      await plLine.click();
      await page.waitForTimeout(500);
      const code = label.slice(0, 4);
      check('a profit and loss line opens its ledger', await page.locator('main select').filter({ hasText: 'Account...' }).first().inputValue() === code, label);
    } else check('the profit and loss draws lines that open', false);

    // A journal opens the record it came from.
    await go(page, '/books?tab=journals');
    const jRow = page.locator('main table tbody tr').first();
    if (await jRow.count()) {
      await jRow.click();
      const rec = page.locator('[data-journal-record]');
      await rec.waitFor({ timeout: 8000 }).catch(() => undefined);
      check('a journal offers the record it came from', await rec.count() > 0);
    }

    // A supplier's account: its last balance is the balance in the list, and the database's.
    await go(page, '/suppliers');
    const supRow = page.locator('main table tbody tr[data-opens]').first();
    if (await supRow.count()) {
      const owedInList = num(await supRow.locator('td').nth(3).innerText());
      await supRow.locator('td').first().click();
      const st = page.locator('[data-supplier-statement]');
      await st.waitFor({ timeout: 8000 }).catch(() => undefined);
      const id = await st.getAttribute('data-supplier-statement').catch(() => null);
      const last = (await st.locator('p', { hasText: /^owed / }).last().innerText().catch(() => '')).replace('owed ', '');
      const db = Number(sql(`SELECT COALESCE((SELECT SUM(amount) FROM supplier_invoice WHERE supplier_id = '${id}'), 0)
                                   - COALESCE((SELECT SUM(amount) FROM supplier_payment WHERE supplier_id = '${id}'), 0)
                                   + COALESCE((SELECT SUM(amount) FROM opening_balance WHERE supplier_id = '${id}' AND voided_at IS NULL), 0)`));
      check('a supplier opens its account, ending at the balance owed', Math.abs(num(last) - db) < 1 && Math.abs(owedInList - db) < 1,
        `statement ${last}, list ${owedInList}, database ${db}`);
      await page.screenshot({ path: `${OUT}/supplier-statement.png`, fullPage: true });
    } else check('the suppliers list has rows that open', false);
    await ctx.close();
  }

  // ---- 7. reports, people and sites open what they summarise -----------------------
  {
    const { ctx, page } = await signIn('HO01', '10.70.0.7');
    // A site's row on Reports opens that site's operations, which head office can now choose.
    await go(page, '/reports');
    const siteRow = page.locator('main table tbody tr[data-opens]').last();
    if (await siteRow.count()) {
      const name = (await siteRow.locator('td').first().locator('p').first().innerText()).trim();
      await siteRow.locator('td').first().click();
      await settle(page);
      const shown = (await page.locator('main h1').first().innerText().catch(() => '')).trim();
      check('a site on Reports opens that site\'s operations', page.url().includes('/site-operations-detail?site=') && shown === name,
        `${page.url().replace(BASE, '')}: ${shown} (asked ${name})`);
    } else check('Reports lists sites that open', false);

    // A day on the full report opens that day's shifts.
    await go(page, '/full-reports');
    const dayRow = page.locator('main table tbody tr[data-opens][aria-label*="open that day"]').first();
    await dayRow.waitFor({ timeout: 8000 }).catch(() => undefined);
    if (await dayRow.count()) {
      await dayRow.locator('td').first().click();
      await settle(page);
      check('a day on the full report opens its shifts', page.url().includes('/shift-closure/reports?date='), page.url().replace(BASE, ''));
    } else check('the full report has days that open', false);

    // An attendant's record leads to their shortages; a shortage to its shift.
    await go(page, '/pump-attendants');
    const att = page.locator('main table tbody tr[data-opens]').first();
    if (await att.count()) {
      await att.locator('td').first().click();
      const link = page.locator('[data-attendant-shorts]');
      await link.waitFor({ timeout: 5000 }).catch(() => undefined);
      if (await link.count()) {
        await link.click();
        await settle(page);
        check('an attendant opens their shortages', page.url().includes('/attendant-shorts?attendant=')
          && await page.locator('[data-attendant-filter]').count() > 0, page.url().replace(BASE, ''));
      } else check('an attendant\'s record links to their shortages', false);
    }
    await go(page, '/attendant-shorts');
    const shortRow = page.locator('main table tbody tr[data-opens]').first();
    if (!(await shortRow.count())) {
      await page.getByLabel('From', { exact: true }).first().fill(new Date(Date.now() - 120 * 86400000).toISOString().slice(0, 10)).catch(() => undefined);
      await settle(page);
    }
    if (await shortRow.count()) {
      await shortRow.locator('td').first().click();
      const sh = page.locator('[data-short-shift]');
      await sh.waitFor({ timeout: 5000 }).catch(() => undefined);
      if (await sh.count()) {
        await sh.click();
        await settle(page);
        check('a shortage opens the shift it was found in', page.url().includes('/shift-closure/reports?shift='), page.url().replace(BASE, ''));
      } else check('a shortage links to its shift', false);
    }
    await ctx.close();
  }

  // ---- 8. shop stock, management reports, the bank -----------------------------------
  {
    const { ctx, page } = await signIn('MGR01', '10.70.0.8');
    const num = (t) => { const m = String(t).replace(/,/g, '').match(/-?\d+(\.\d+)?/); return m ? Number(m[0]) : NaN; };
    // An item opens its stock card, which ends at the on-hand figure in the list.
    await go(page, '/other-stocks');
    const item = page.locator('main table tbody tr[data-opens]').first();
    if (await item.count()) {
      const listed = num(await item.locator('td').nth(2).innerText());
      await item.locator('td').first().click();
      const cardBox = page.locator('[data-stock-card]');
      await cardBox.waitFor({ timeout: 8000 }).catch(() => undefined);
      // The panel opens at once; its lines come from the server after.
      const firstLine = cardBox.locator('p', { hasText: /^on hand / }).first();
      await firstLine.waitFor({ timeout: 10000 }).catch(() => undefined);
      const first = await firstLine.innerText().catch(() => '');
      const said = first ? '' : (await cardBox.innerText().catch(() => '')).slice(0, 120);
      check('a shop item opens its stock card, ending at what the list says is on hand',
        first !== '' && num(first) === listed, `card ${first || `none: "${said}"`}, list ${listed}`);
      await page.keyboard.press('Escape');
    } else check('other stocks lists items that open', false);

    // A duty period opens its shift.
    await go(page, '/management-reports');
    await page.getByRole('button', { name: 'Duty periods' }).click().catch(() => undefined);
    await settle(page);
    const duty = page.locator('main table tbody tr[data-opens]').first();
    if (await duty.count()) {
      await duty.locator('td').first().click();
      await settle(page);
      check('a duty period opens its shift', page.url().includes('/shift-closure/reports?shift='), page.url().replace(BASE, ''));
    } else check('duty periods have rows that open', false);

    // The bank: a tap on a row picks it for matching; a books item opens its record.
    await go(page, '/books?tab=bank');
    const recRow = page.locator('[data-rec-item]').first();
    await recRow.waitFor({ timeout: 8000 }).catch(() => undefined);
    if (await recRow.count()) {
      await recRow.locator('td').nth(1).click();
      check('a tap on a reconciliation row picks it', await recRow.locator('input[type="checkbox"]').isChecked());
      const bookLink = page.locator('[data-rec-item="BOOK"] a', { hasText: 'Open the record' }).first();
      check('an item in the books offers its record', await bookLink.count() > 0);
    } else console.log('NOTE  nothing open on the bank reconciliation: the row checks were not exercised');
    await ctx.close();
  }

  // ---- 4b. the depot: a load opens itself, from anywhere that names it ----------
  {
    const { ctx, page } = await signIn('HO01', '10.70.0.9');
    {
      // A load from the books or a statement arrives as ?load=&from=: the drawer opens on it,
      // and its figures are the database's.
      const [lid, inv, bd, litres, metered, dipped] = sql(`SELECT bs.id, bs.invoice_no, fn_business_date(bs.site_id, bs.loaded_at),
            bs.litres, COALESCE(bs.metered_litres, 0), COALESCE(bs.dipped_litres, 0)
          FROM bulk_sale bs WHERE bs.payment_terms = 'CREDIT' ORDER BY bs.loaded_at DESC LIMIT 1`).split('|');
      const answers = [];
      const listen = async (r) => { if (r.url().includes('/api/depot/bulk-sales')) answers.push(`${r.status()} ${r.url().split('?')[1]} -> ${(await r.text().catch(() => '')).slice(0, 160)}`); };
      page.on('response', listen);
      await go(page, `/depot?load=${lid}&from=${bd}`);
      const drawer = page.getByRole('dialog', { name: `Load ${inv}` });
      await drawer.waitFor({ timeout: 15000 }).catch(() => undefined);
      page.off('response', listen);
      const opened = await drawer.count() > 0;
      check('a link to a depot load opens it', opened, opened ? `${inv} on ${bd}`
        : `${inv} on ${bd}; panel: ${(await page.locator('[data-loads]').innerText().catch(() => 'no panel')).replace(/\s+/g, ' ').slice(0, 300)}; api: ${answers.join(' | ') || 'not called'}`);
      if (!opened) await page.screenshot({ path: `${OUT}/depot-load-fail.png`, fullPage: true });
      if (await drawer.count()) {
        const text = await drawer.innerText();
        const has = (n) => text.replace(/[,\s]/g, '').includes(String(Math.round(Number(n))));
        check('the load shows the litres billed, metered and dipped of the database',
          has(litres) && has(metered) && has(dipped), `${litres} / ${metered} / ${dipped}`);
        await page.screenshot({ path: `${OUT}/depot-load.png`, fullPage: true });
        await drawer.locator('[data-load-customer]').click();
        await settle(page);
        check('a load opens its customer\'s statement', page.url().includes('/credit-customers?customer='), page.url().replace(BASE, ''));
      }

      // A past depot shift shows its own loads: the count the shift recorded.
      await go(page, '/depot');
      await page.locator('[data-depot-shift]').first().waitFor({ timeout: 10000 }).catch(() => undefined);
      const sh = page.locator('[data-depot-shift]').filter({ hasNotText: /· 0 loads? ·/ }).first();
      if (await sh.count()) {
        const id = await sh.getAttribute('data-depot-shift');
        const want = Number(sql(`SELECT count(*) FROM bulk_sale bs JOIN shift s ON s.id = '${id}'
            WHERE bs.site_id = s.site_id AND bs.loaded_at >= s.opened_at AND bs.loaded_at <= COALESCE(s.closed_at, now())`));
        await sh.click();
        await page.locator('[data-load-shift]').waitFor({ timeout: 8000 }).catch(() => undefined);
        await page.waitForTimeout(400);
        const got = await page.locator('[data-loads] tbody tr[data-load]').count();
        check('a depot shift opens its own loads', got === want, `screen ${got}, database ${want}`);
      } else check('the depot has past shifts with loads', false);

      // A customer statement's depot line opens the load.
      const [cust, from] = sql(`SELECT bs.customer_id, (fn_business_date(bs.site_id, bs.loaded_at) - 1)::text
          FROM bulk_sale bs WHERE bs.payment_terms = 'CREDIT' ORDER BY bs.loaded_at DESC LIMIT 1`).split('|');
      await go(page, `/credit-customers?customer=${cust}`);
      const dl = page.locator('tr[data-opens][title="Open this depot load"]').first();
      await dl.waitFor({ timeout: 8000 }).catch(() => undefined);
      if (await dl.count()) {
        await dl.locator('td').first().click();
        await settle(page);
        check('a depot load on a customer statement opens the load', page.url().includes('/depot?load='), page.url().replace(BASE, ''));
      } else check('a depot load on a customer statement opens the load', false, `no depot line from ${from}`);
    }
    await ctx.close();
  }

  // ---- the session: script cannot read it, another site cannot use it ------------
  {
    const { ctx, page } = await signIn('HO01', '10.70.0.11');
    const res = await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
    await settle(page);
    const cookie = (await ctx.cookies()).find((c) => c.name === 'fcms_session');
    check('the session is a cookie script cannot read (HttpOnly, SameSite Strict)',
      !!cookie && cookie.httpOnly && cookie.sameSite === 'Strict', cookie ? `httpOnly ${cookie.httpOnly}, sameSite ${cookie.sameSite}` : 'no cookie');
    const stored = await page.evaluate(() => [...Object.keys(sessionStorage), ...Object.keys(localStorage)]
      .filter((k) => /token|session/i.test(k) || /^ey[A-Za-z0-9_-]+\./.test(sessionStorage.getItem(k) ?? localStorage.getItem(k) ?? '')));
    check('the page keeps no token in storage', stored.length === 0, stored.join(', '));
    const csp = res?.headers()['content-security-policy'] ?? '';
    check('pages carry a content security policy with a fresh nonce for scripts',
      /script-src [^;]*'nonce-[^']+'/.test(csp) && /'strict-dynamic'/.test(csp) && !/script-src[^;]*'unsafe-inline'/.test(csp), csp.slice(0, 140));
    const res2 = await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
    const n1 = /'nonce-([^']+)'/.exec(csp)?.[1], n2 = /'nonce-([^']+)'/.exec(res2?.headers()['content-security-policy'] ?? '')?.[1];
    check('the nonce changes on every page', !!n1 && !!n2 && n1 !== n2);
    // A forged change: the cookie (as a page on another site could make the browser
    // send it) without the app's own header. Refused before it reaches anything.
    const forged = await fetch(`${API}/api/auth/logout`, { method: 'POST', headers: { Cookie: `fcms_session=${cookie?.value}`, 'X-Forwarded-For': '10.70.0.11' } });
    const fj = await forged.json().catch(() => ({}));
    check('a change sent with the cookie but not from the app is refused (CSRF)', forged.status === 403 && fj.code === 'CROSS_SITE_REQUEST', `${forged.status} ${fj.code ?? ''}`);
    // ...and the app itself still works: the session is still good after the forgery.
    await go(page, '/credit-customers');
    check('the app\'s own requests still go through', await page.locator('main').getByText(/credit/i).first().count() > 0 && !/sign-up-login-screen/.test(page.url()), page.url().replace(BASE, ''));
    await ctx.close();
  }

  // ---- light by default; dark on request, and it stays ----------------------------
  {
    const { ctx, page } = await signIn('HO01', '10.70.0.12');
    await go(page, '/');
    const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
    const ground = async () => {
      const rgb = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      const [r, g, b] = (rgb.match(/\d+/g) ?? ['0', '0', '0']).map(Number);
      return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    };
    const t0 = await theme(), l0 = await ground();
    check('a new device opens in light mode', t0 === 'light' && l0 > 0.8, `${t0}, page lightness ${l0.toFixed(2)}`);
    await page.screenshot({ path: `${OUT}/theme-light.png` });
    await page.getByRole('button', { name: 'Switch to dark mode' }).first().click();
    await page.waitForTimeout(250);
    const t1 = await theme(), l1 = await ground();
    check('the sun and moon button switches to dark at once', t1 === 'dark' && l1 < 0.2, `${t1}, page lightness ${l1.toFixed(2)}`);
    await go(page, '/losses');
    const t2 = await theme(), l2 = await ground();
    check('dark stays on the next page, served dark by the server', t2 === 'dark' && l2 < 0.2, `${t2}, page lightness ${l2.toFixed(2)}`);
    await page.screenshot({ path: `${OUT}/theme-dark.png` });
    await page.getByRole('button', { name: 'Switch to light mode' }).first().click();
    await go(page, '/');
    check('and switches back to light', (await theme()) === 'light');
    await ctx.close();
  }

  // ---- a station sees only its own site ----------------------------------------
  {
    const { ctx, page } = await signIn('MGR01', '10.70.0.2');
    const own = sql(`SELECT s.name FROM staff st JOIN site s ON s.id = st.site_id WHERE st.employee_no = 'MGR01'`);
    await go(page, '/');
    const others = sql(`SELECT string_agg(name, '|') FROM site WHERE kind <> 'HEAD_OFFICE' AND name <> '${own.replace(/'/g, "''")}'`);
    const text = await page.locator('main').innerText();
    const leaked = others ? others.split('|').filter((n) => text.includes(n)) : [];
    check('a station manager\'s dashboard holds only their own site', leaked.length === 0, leaked.join(', '));
    await go(page, '/depot');
    const depotText = await page.locator('main').innerText();
    check('a station manager opening the depot is told it is not theirs, not that there is none',
      !/No depot in this company/.test(depotText) && /depot/i.test(depotText), depotText.replace(/\s+/g, ' ').slice(0, 160));

    // ---- 5. the shift screens: allocation, closure, dips, meters --------------------
    const site = sql(`SELECT site_id FROM staff WHERE employee_no = 'MGR01'`);
    // Site operations: a tank card opens its tank; a pump card says who holds it.
    await go(page, `/site-operations-detail`);
    const tankCard = page.locator('main [data-opens][aria-label*="tank"]').first();
    if (await tankCard.count()) {
      await tankCard.click();
      await settle(page);
      check('a tank card on site operations opens that tank', /\/inventory\/tanks\?tank=/.test(page.url()), page.url().replace(BASE, ''));
    } else check('site operations draws tank cards that open', false);

    // Shift operations: a shift waiting for approval can be read before it is signed.
    await go(page, '/shift-operations');
    const review = page.locator('[data-review]').first();
    if (await review.count()) {
      const id = await review.getAttribute('data-review');
      await review.click();
      await settle(page);
      await page.locator('[data-shift-tanks]').waitFor({ timeout: 8000 }).catch(() => undefined);
      check('a shift waiting for approval opens for review, dips and meters shown',
        page.url().includes(`shift=${id}`) && await page.locator('[data-shift-meters] tbody tr').count() > 0, page.url().replace(BASE, ''));
    } else console.log('NOTE  no shift waiting for approval at MGR01\'s site: the review link was not exercised');

    // The open shift's roster and close screen are checked in closeflow.mjs, which opens one.

    // A pump card opens the pump, shift by shift; its figures are the meter events'.
    await go(page, '/site-operations-detail');
    const pumpCard = page.locator('main [data-opens][aria-label^="Pump "]').first();
    if (await pumpCard.count()) {
      await pumpCard.click();
      await settle(page);
      const code = new URL(page.url()).searchParams.get('pump');
      check('a pump card opens that pump\'s history', page.url().includes('/pump-history?pump='), page.url().replace(BASE, ''));
      await page.locator('[data-pump-rows] tbody tr').first().waitFor({ timeout: 10000 }).catch(() => undefined);
      const first = page.locator('[data-pump-rows] tbody tr').first();
      if (await first.count()) {
        const cells = await first.locator('td').allInnerTexts();
        const db = sql(`SELECT round(me.gross_litres, 2) FROM meter_event me JOIN nozzle n ON n.id = me.nozzle_id
            JOIN pump pu ON pu.id = n.pump_id JOIN shift sh ON sh.id = me.shift_id
            JOIN meter_reading o ON o.id = me.opening_reading_id
           WHERE pu.site_id = '${site}' AND pu.code = '${code}'
           ORDER BY sh.business_date DESC, sh.opened_at DESC, n.code, o.captured_at LIMIT 1`);
        const shown = Number(cells[6].replace(/[^0-9.-]/g, ''));
        check('the pump\'s latest holding shows the database\'s litres', Math.abs(shown - Number(db)) < 0.005, `screen ${shown}, database ${db}`);
        await page.screenshot({ path: `${OUT}/pump-history.png`, fullPage: true });
        await first.locator('td').first().click();
        await settle(page);
        check('a pump\'s holding opens its shift', page.url().includes('/shift-closure/reports?shift='), page.url().replace(BASE, ''));
      } else check('the pump has holdings to show', false);
    } else check('site operations draws pump cards that open', false);
    await ctx.close();
  }

  // ---- 8. opening balances: recorded on the screen, on the account, in the books, voided ----
  {
    // A customer with no history, as a company starting in FCMS has.
    const [siteId, tenantId] = sql(`SELECT id, tenant_id FROM site WHERE code = 'KIB01'`).split('|');
    const code = 'OB' + Date.now().toString().slice(-6);
    const custId = sql(`INSERT INTO credit_customer (tenant_id, site_id, code, name, credit_limit, payment_terms_days, is_active)
                        VALUES ('${tenantId}', '${siteId}', '${code}', 'Opening test ${code}', 2000000, 30, true) RETURNING id`).split('\n')[0];
    const busy = sql(`SELECT c.code FROM credit_customer c WHERE c.site_id = '${siteId}' AND c.is_active
                        AND EXISTS (SELECT 1 FROM credit_sale s WHERE s.customer_id = c.id) ORDER BY c.code LIMIT 1`);

    const { ctx, page } = await signIn('HO01', '10.70.0.8');
    await go(page, '/opening-balances');
    check('opening balances: head office is offered the screen', await page.locator('aside a[href="/opening-balances"]').count() > 0);
    await page.locator('[data-opening-tab="customers"]').click();
    const row = page.locator(`[data-opening-customer="${code}"]`);
    await row.locator('input').nth(0).fill('750000');
    await row.locator('input').nth(1).fill('Debtors list from the old system');
    await row.getByRole('button', { name: 'Record' }).click();
    await page.locator(`[data-opening-customer="${code}"][data-opens]`).waitFor({ timeout: 10000 }).catch(() => undefined);
    const bal = Number(sql(`SELECT balance FROM v_credit_ageing WHERE customer_id = '${custId}'`));
    const gl = Number(sql(`SELECT COALESCE(SUM(l.amount), 0) FROM gl_line l JOIN gl_account a ON a.id = l.account_id
                            WHERE a.code = '1100' AND l.customer_id = '${custId}'`));
    check('opening balances: a customer opening recorded on the screen is on the account and in the books',
      bal === 750000 && gl === 750000, `account ${bal}, books ${gl}`);
    await page.screenshot({ path: `${OUT}/opening-balances.png`, fullPage: true });

    // The server's rule, in its own words, beside the button.
    if (busy) {
      const b = page.locator(`[data-opening-customer="${busy}"]`);
      await b.locator('input').nth(0).fill('1000');
      await b.locator('input').nth(1).fill('test');
      await b.getByRole('button', { name: 'Record' }).click();
      await settle(page);
      const said = await b.innerText();
      check('opening balances: an account that already moved is refused, saying why', /already has entries/.test(said), said.slice(0, 160));
    }

    // The customer's statement starts with the balance brought forward.
    await go(page, `/credit-customers?customer=${custId}`);
    const stmtText = await page.locator('main').innerText();
    check('opening balances: the statement shows the balance brought forward', /brought forward/i.test(stmtText));

    // Void: out of the account and out of the books.
    await go(page, `/opening-balances?customer=${custId}`);
    const drawer = page.locator('[data-opening-void]');
    await drawer.waitFor({ timeout: 8000 }).catch(() => undefined);
    await drawer.locator('textarea').fill('Taken from the wrong month');
    await drawer.getByRole('button', { name: 'Void this opening' }).click();
    await settle(page);
    const after = Number(sql(`SELECT balance FROM v_credit_ageing WHERE customer_id = '${custId}'`));
    const glAfter = Number(sql(`SELECT COALESCE(SUM(l.amount), 0) FROM gl_line l JOIN gl_account a ON a.id = l.account_id
                                 WHERE a.code = '1100' AND l.customer_id = '${custId}'`));
    check('opening balances: a void takes it out of the account and the books', after === 0 && glAfter === 0, `account ${after}, books ${glAfter}`);
    await ctx.close();

    // On a phone: the work is reachable without sideways scrolling of the page.
    const phone = await signIn('HO01', '10.70.0.9', { width: 390, height: 844 });
    await go(phone.page, '/opening-balances');
    const wide = await phone.page.evaluate(() => document.documentElement.scrollWidth);
    check('opening balances: fits a phone (390 px)', wide <= 392, `page ${wide} px wide`);
    await phone.page.screenshot({ path: `${OUT}/opening-balances-phone.png`, fullPage: true });
    await phone.ctx.close();

    // A supervisor is not offered it, and the screen says who does it.
    const sup = await signIn('SUP01', '10.70.0.10');
    await go(sup.page, '/opening-balances');
    check('opening balances: a supervisor is not offered the screen, and is told who records them',
      await sup.page.locator('aside a[href="/opening-balances"]').count() === 0
      && /head office or an accountant/.test(await sup.page.locator('main').innerText()));
    await sup.ctx.close();
  }

  // ---- 9. every export downloads a CSV that is whole and agrees -----------------------
  {
    // Quoted cells may hold commas, quotes and line breaks (lib/csv.ts).
    const parseCsv = (text) => {
      const rows = []; let row = [], cell = '', q = false;
      text = text.replace(/^\ufeff/, '');
      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (q) {
          if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
          else if (ch === '"') q = false;
          else cell += ch;
        } else if (ch === '"') q = true;
        else if (ch === ',') { row.push(cell); cell = ''; }
        else if (ch === '\r' && text[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; }
        else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
        else cell += ch;
      }
      if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
      return rows;
    };
    const exportOf = async (page) => {
      const btn = page.getByRole('button', { name: /^\s*Export/ }).first();
      if (!(await btn.count())) return null;
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), btn.click()]);
      const file = await dl.path();
      return { name: dl.suggestedFilename(), rows: parseCsv(fs.readFileSync(file, 'utf8')) };
    };
    const { ctx, page } = await signIn('HO01', '10.70.0.11');
    // Site operations exports the chosen site's shifts TODAY: it may rightly be
    // empty, so it must have exactly the database's count (the first run
    // expected rows, and head office's first site was the depot, idle today).
    const stationId = sql(`SELECT id FROM site WHERE code = 'KIB01'`);
    const todaysShifts = () => Number(sql(`SELECT count(*) FROM shift WHERE site_id = '${stationId}' AND state <> 'VOID'
                                             AND business_date = fn_business_date('${stationId}', now())`));
    for (const route of ['/', `/site-operations-detail?site=${stationId}`, '/reports', '/full-reports', '/shift-closure/reports', '/expenses']) {
      await go(page, route);
      const x = await exportOf(page).catch((e) => ({ error: String(e).slice(0, 120) }));
      if (!x) { check(`export ${route}: the screen offers an export`, false); continue; }
      if (x.error) { check(`export ${route}: a file downloads`, false, x.error); continue; }
      const [head, ...data] = x.rows;
      const ragged = data.filter((r) => r.length !== head.length).length;
      const broken = data.flat().filter((c) => /^(NaN|undefined|null|Invalid Date)$|\[object Object\]/.test(c)).length;
      const expected = route.startsWith('/site-operations-detail') ? todaysShifts() : null;
      check(`export ${route}: ${x.name} has ${expected === null ? 'rows' : `the database's ${expected} shift(s) today`}, every row as wide as its header, no broken cells`,
        /\.csv$/.test(x.name) && (expected === null ? data.length > 0 : data.length === expected) && ragged === 0 && broken === 0,
        `${data.length} rows, ${head.length} columns, ${ragged} ragged, ${broken} broken`);
    }

    // The expenses export, for a period chosen on the screen, totals what the database holds.
    const [lo, hi] = sql(`SELECT max(business_date) - 30, max(business_date) FROM expense`).split('|');
    await go(page, '/expenses');
    await page.getByLabel('From', { exact: true }).fill(lo);
    await page.getByLabel('To', { exact: true }).fill(hi);
    await settle(page);
    const x = await exportOf(page).catch(() => null);
    if (x) {
      const [head, ...data] = x.rows;
      const col = head.findIndex((h) => h.startsWith('Amount'));
      const total = data.reduce((t, r) => t + Number(r[col]), 0);
      const db = Number(sql(`SELECT COALESCE(SUM(amount), 0) FROM expense WHERE business_date BETWEEN '${lo}' AND '${hi}'`));
      const n = Number(sql(`SELECT count(*) FROM expense WHERE business_date BETWEEN '${lo}' AND '${hi}'`));
      check('export /expenses: the file totals the database for the chosen period', Math.abs(total - db) < 0.01 && data.length === n,
        `file ${total} in ${data.length} rows, database ${db} in ${n} rows (${lo} to ${hi})`);
    } else check('export /expenses: the period\'s file downloads', false);
    await ctx.close();
  }

  // ---- 10. onboarding a second client on the same server ------------------------------
  // The administrator creates a company and gives its head office a first
  // password; that person signs in with the company's code, sets their own
  // password and gives a new supervisor a temporary one; the supervisor signs
  // in. Both companies have an HO01. Runs last: the company is switched off
  // at the end, so a rerun signs in as before.
  {
    // API calls carry the token sign-in returns to callers that are not the web app.
    const asUser = async (employeeNo, password, company, xff) => {
      const r = await fetch(API + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': xff },
        body: JSON.stringify({ employeeNo, password, company: company || null }) });
      const j = r.ok ? await r.json() : {};
      const call = async (method, url, body, key) => {
        const res = await fetch(API + url, { method, headers: { Authorization: 'Bearer ' + j.token, 'Content-Type': 'application/json',
          'X-Forwarded-For': xff, ...(key ? { 'Idempotency-Key': key } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
        let data = null; try { data = await res.json(); } catch { /* empty */ }
        return { status: res.status, ok: res.ok, data };
      };
      return { status: r.status, ...j, post: (u, b, k) => call('POST', u, b ?? {}, k), get: (u) => call('GET', u) };
    };
    const admin = await signIn('SYSADMIN', '10.70.0.20');
    const adminApi = await asUser('SYSADMIN', PASSWORD, null, '10.70.0.23');
    const name = `Pilot Client ${Date.now().toString().slice(-5)}`;
    const mk = await adminApi.post('/api/v1/organisation/companies', { name, legalName: null, registrationNo: null, taxId: null, countryCode: 'UG', baseCurrency: 'UGX',
              timezone: 'Africa/Kampala', headOfficeName: `${name} head office`, headOfficeAddress: null,
              headOfficeEmployeeNo: 'HO01', headOfficeManagerName: 'Pilot Head', headOfficePhone: null }, `e2e-${name}`);
    const company = mk.ok ? mk.data : null;
    check('onboarding: the administrator creates a second company', !!company?.id, `${mk.status} ${JSON.stringify(mk.data).slice(0, 120)}`);
    const code = company ? sql(`SELECT sign_in_code FROM tenant WHERE id = '${company.id}'`) : '';
    if (company) {
      await adminApi.post('/api/v1/organisation/sites', { companyId: company.id, code: 'PS1', name: `${name} station`, kind: 'STATION',
        address: null, timezone: 'Africa/Kampala', dayStartsAt: '06:00:00', revenueTarget: null }, `e2e-site-${name}`);
    }
    await go(admin.page, '/companies');
    const card = admin.page.locator(`[data-sign-in-code="${code}"]`).locator('xpath=ancestor::div[.//button[@data-first-password]][1]');
    check('onboarding: the company card shows its sign-in code', (await admin.page.locator(`[data-sign-in-code="${code}"]`).count()) === 1, code);
    await card.locator('[data-first-password]').click();
    const shown = admin.page.locator('[data-first-password-shown]');
    await shown.waitFor({ timeout: 10000 }).catch(() => undefined);
    const shownText = await shown.innerText().catch(() => '');
    const firstPw = (shownText.match(/[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}/) || [''])[0];
    check('onboarding: the administrator is shown code, number and a first password once', !!firstPw && shownText.includes(code) && shownText.includes('HO01'), shownText.slice(0, 160));
    await admin.page.screenshot({ path: `${OUT}/onboarding-first-password.png` });
    await admin.ctx.close();

    // The client's head office: the sign-in screen now asks for the company.
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'X-Forwarded-For': '10.70.0.21' } });
    const page = await ctx.newPage();
    await page.goto(BASE + '/sign-up-login-screen', { waitUntil: 'domcontentloaded' });
    await page.locator('[data-company-field]').waitFor({ timeout: 10000 }).catch(() => undefined);
    check('onboarding: with two companies the sign-in screen asks for the company', await page.locator('#company').count() === 1);
    await page.fill('#company', code); await page.fill('#email', 'HO01'); await page.fill('#password', firstPw);
    await page.click('button[type="submit"]');
    await page.waitForURL((u) => !u.pathname.startsWith('/sign-up-login-screen'), { timeout: 20000 }).catch(() => undefined);
    await page.goto(BASE + '/change-password', { waitUntil: 'domcontentloaded' });
    await settle(page);
    const boxes = page.locator('input[type="password"]');
    const NEWPW = 'Pilot-Head-2026!';
    if (await boxes.count() >= 3) { await boxes.nth(0).fill(firstPw); await boxes.nth(1).fill(NEWPW); await boxes.nth(2).fill(NEWPW); }
    else { await boxes.nth(0).fill(NEWPW); await boxes.nth(1).fill(NEWPW); }
    await page.getByRole('button', { name: 'Set my password' }).click();
    await page.waitForTimeout(2500);
    const head = await asUser('HO01', NEWPW, code, '10.70.0.24');
    check('onboarding: the client signs in with code, number and first password, then sets their own',
      head.status === 200 && head.fullName === 'Pilot Head' && head.mustChangePassword === false, `${head.status} ${head.fullName} ${head.mustChangePassword}`);

    // They appoint a supervisor and give them a temporary password from Users.
    const site = company ? sql(`SELECT id FROM site WHERE tenant_id = '${company.id}' AND code = 'PS1'`) : '';
    const ap = await head.post('/api/v1/organisation/people',
      { siteId: site, employeeNo: 'SUP01', fullName: 'Pilot Supervisor', role: 'SUPERVISOR', phone: null, hiredOn: null }, `e2e-sup-${name}`);
    check('onboarding: the client appoints their own supervisor (SUP01, as the first company has)', ap.ok, `${ap.status} ${JSON.stringify(ap.data).slice(0, 120)}`);
    await go(page, '/users');
    const supCard = page.locator('div', { hasText: 'Pilot Supervisor' }).filter({ has: page.locator('[data-temp-password]') }).last();
    await supCard.locator('[data-temp-password]').click();
    const issued = page.locator('[data-issued-password]');
    await issued.waitFor({ timeout: 10000 }).catch(() => undefined);
    const tempPw = ((await issued.innerText().catch(() => '')).match(/[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}/) || [''])[0];
    check('onboarding: head office gives the supervisor a temporary password, shown once', !!tempPw);
    await page.screenshot({ path: `${OUT}/onboarding-temporary-password.png`, fullPage: true });
    await ctx.close();

    const ip = { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.70.0.22' };
    const supLogin = await fetch(API + '/api/auth/login', { method: 'POST', headers: ip, body: JSON.stringify({ employeeNo: 'SUP01', password: tempPw, company: code }) });
    const supJ = supLogin.ok ? await supLogin.json() : {};
    check('onboarding: the supervisor signs in to their own company, and must change the password',
      supLogin.status === 200 && supJ.fullName === 'Pilot Supervisor' && supJ.mustChangePassword === true, `${supLogin.status} ${supJ.fullName}`);
    // Audit 16 Dec 2026, item 3: until it is changed, a temporary password
    // opens only the way to change it -- not the rest of the API.
    const tH = { Authorization: 'Bearer ' + supJ.token, 'X-Forwarded-For': '10.70.0.22' };
    const tAlerts = await fetch(API + '/api/v1/dashboard/alerts', { headers: tH });
    const tAlertsJ = await tAlerts.json().catch(() => ({}));
    const tMe = await fetch(API + '/api/auth/me', { headers: tH });
    check('onboarding: on the temporary password the API refuses everything but changing it',
      tAlerts.status === 403 && tAlertsJ.code === 'PASSWORD_CHANGE_REQUIRED' && tMe.status === 200, `alerts ${tAlerts.status} ${tAlertsJ.code}, me ${tMe.status}`);

    // The first company's HO01, same number: refused without a company, in with its own code.
    const firstCode = sql(`SELECT t.sign_in_code FROM tenant t JOIN staff s ON s.tenant_id = t.id WHERE s.employee_no = 'HO01' AND t.id <> '${company?.id}' ORDER BY t.created_at LIMIT 1`);
    const noCo = await fetch(API + '/api/auth/login', { method: 'POST', headers: ip, body: JSON.stringify({ employeeNo: 'HO01', password: PASSWORD }) });
    const withCo = await fetch(API + '/api/auth/login', { method: 'POST', headers: ip, body: JSON.stringify({ employeeNo: 'HO01', password: PASSWORD, company: firstCode }) });
    const withJ = withCo.ok ? await withCo.json() : {};
    check('onboarding: two HO01s -- without a company sign-in asks for it; with its code each gets their own',
      noCo.status === 400 && withCo.status === 200 && withJ.fullName !== 'Pilot Head', `${noCo.status} / ${withCo.status} ${withJ.fullName}`);

    // Switch the test company off, on its card: the server is back to one
    // company, the supervisor's session ends, and nobody can sign in to it.
    const admin2 = await signIn('SYSADMIN', '10.70.0.25');
    await go(admin2.page, '/companies');
    const card2 = admin2.page.locator(`[data-sign-in-code="${code}"]`).locator('xpath=ancestor::div[.//button[@data-switch-off]][1]');
    await card2.locator('[data-switch-off]').click();
    const dlg = admin2.page.locator('[data-switch-off-dialog]');
    await dlg.waitFor({ timeout: 8000 }).catch(() => undefined);
    await dlg.locator('textarea').fill('Pilot test finished');
    // Wait for THIS company's switch-off to answer. It waited for any
    // switched-off card, and flow.mjs leaves one: the session was asked about
    // while the request was still in flight, and answered 200.
    const switched = admin2.page.waitForResponse((r) => r.url().includes('/switch-off') && r.request().method() === 'POST', { timeout: 15000 }).catch(() => null);
    await dlg.getByRole('button', { name: 'Switch off' }).click();
    const switchRes = await switched;
    // THIS company's card, marked switched off: any card's marker proved
    // nothing, and the count hid which half failed (CI, 16 Dec 2026).
    // Read back from a fresh load: the card as saved, found with Playwright's
    // own has/filter (an XPath ancestor lookup missed it while the screen
    // showed it -- audit-shots, 16 Dec 2026).
    await go(admin2.page, '/companies');
    // The block whose own child is THIS sign-in code: a wrapper around every
    // card would hold another company's marker too.
    const offCard = admin2.page.locator(`div:has(> [data-sign-in-code="${code}"])`).locator('[data-switched-off]');
    await offCard.first().waitFor({ timeout: 15000 }).catch(() => undefined);
    const offShown = await offCard.count();
    const switchStatus = switchRes ? switchRes.status() : 'no response seen';
    const supAfter = await fetch(API + '/api/auth/me', { headers: { Authorization: 'Bearer ' + supJ.token, 'X-Forwarded-For': '10.70.0.22' } });
    const opts = await (await fetch(API + '/api/auth/sign-in-options')).json();
    const again = await fetch(API + '/api/auth/login', { method: 'POST', headers: ip, body: JSON.stringify({ employeeNo: 'SUP01', password: tempPw, company: code }) });
    check('onboarding: switched off on its card, with a reason -- its sessions end and nobody signs in to it',
      offShown >= 1 && supAfter.status === 401 && again.status === 401 && opts.askCompany === false,
      `card ${offShown} (switch-off answered ${switchStatus}), session ${supAfter.status}, sign-in ${again.status}, asks ${opts.askCompany}`);
    await admin2.page.screenshot({ path: `${OUT}/company-switched-off.png`, fullPage: true });
    await admin2.ctx.close();
  }

  // ---- 11. a bank match undone on the reconciliation screen, then matched again ---------
  {
    const acct = sql(`SELECT ma.id FROM money_account ma WHERE ma.kind = 'MOBILE_MONEY' AND ma.tenant_id = (SELECT tenant_id FROM staff WHERE employee_no = 'ACC01' LIMIT 1)
                       AND EXISTS (SELECT 1 FROM bank_match m WHERE m.money_account_id = ma.id AND m.undone_at IS NULL AND m.kind = 'AUTO') LIMIT 1`);
    if (!acct) {
      check('bank: an account with automatic matches to undo', false, 'none in the demo');
    } else {
      const latest = sql(`SELECT id FROM bank_match WHERE money_account_id = '${acct}' AND undone_at IS NULL ORDER BY matched_at DESC, id LIMIT 1`);
      const { ctx, page } = await signIn('ACC01', '10.70.0.26');
      await go(page, '/books');
      await page.getByRole('button', { name: 'Bank & mobile money', exact: true }).click();
      await settle(page);
      await page.locator('select').first().selectOption(acct).catch(() => undefined);
      await settle(page);
      const box = page.locator('[data-matches]');
      await box.locator('summary').click();
      const row = box.locator('tr[data-match]').first();
      await row.locator('[data-undo-match]').click();
      await row.getByRole('button', { name: 'Yes, undo' }).click();
      await settle(page);
      const undone = sql(`SELECT undone_at IS NOT NULL FROM bank_match WHERE id = '${latest}'`) === 't';
      check('bank: the latest match is undone on the screen, after a confirmation', undone);
      await page.screenshot({ path: `${OUT}/bank-match-undone.png`, fullPage: true });
      await page.getByRole('button', { name: 'Match automatically' }).click();
      await settle(page);
      const open = sql(`SELECT count(*) FROM fn_bank_unmatched('${acct}', current_date)`);
      check('bank: matched again automatically, nothing left open', open === '0', `${open} open`);
      await ctx.close();
    }
  }

  // ---- 12. the group view: two countries read together (1090) ------------------------
  {
    const api = async (who, xff) => {
      const r = await fetch(API + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': xff },
        body: JSON.stringify({ employeeNo: who, password: PASSWORD,
          company: sql(`SELECT sign_in_code FROM tenant WHERE is_active ORDER BY created_at LIMIT 1`) }) });
      const j = r.ok ? await r.json() : {};
      const call = async (method, url, body) => {
        const res = await fetch(API + url, { method, headers: { Authorization: 'Bearer ' + j.token, 'Content-Type': 'application/json', 'X-Forwarded-For': xff },
          body: body === undefined ? undefined : JSON.stringify(body) });
        let data = null; try { data = await res.json(); } catch { /* empty */ }
        return { status: res.status, data };
      };
      return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b ?? {}) };
    };
    const demo = sql(`SELECT t.id FROM tenant t JOIN staff s ON s.tenant_id = t.id WHERE s.employee_no = 'HO01' AND t.is_active ORDER BY t.created_at LIMIT 1`);
    const kenya = sql(`SELECT id FROM tenant WHERE base_currency = 'KES' AND name LIKE 'Nakuru Fuels %' ORDER BY created_at DESC LIMIT 1`);
    const groupName = `Group test ${Date.now() % 100000}`;
    const admin = await api('SYSADMIN', '10.70.0.40');
    try {
      check('group: there is a Kenyan company to group with (flow.mjs made it)', !!kenya);
      const a1 = await admin.post(`/api/v1/organisation/companies/${demo}/group`, { groupName, reportingCurrency: 'USD' });
      const a2 = await admin.post(`/api/v1/organisation/companies/${kenya}/group`, { groupName, reportingCurrency: null });
      check('group: the platform administrator puts Uganda and Kenya in one group', a1.status === 200 && a2.status === 200,
        `${a1.status} ${a1.data?.message ?? ''} / ${a2.status} ${a2.data?.message ?? ''}`);
      const sup = await api('SUP01', '10.70.0.41');
      const refused = await sup.get('/api/group');
      check('group: a supervisor is refused the group view', refused.status === 403, `${refused.status}`);

      // The month the demo has books in, and its fuel sales from the ledger.
      const month = sql(`SELECT to_char(max(posting_date), 'YYYY-MM') FROM gl_journal WHERE tenant_id = '${demo}'`);
      const sales = Number(sql(`SELECT -COALESCE(sum(l.amount), 0) FROM gl_line l JOIN gl_journal j ON j.id = l.journal_id
                                  JOIN gl_account a ON a.id = l.account_id
                                 WHERE j.tenant_id = '${demo}' AND a.code IN ('4000','4010','4020','4090')
                                   AND to_char(j.posting_date, 'YYYY-MM') = '${month}'`));
      const { ctx, page } = await signIn('HO01', '10.70.0.42');
      await go(page, '/');
      check('group: head office is offered the Group view', await page.locator('aside a[href="/group"]').count() > 0);
      await go(page, '/group');
      await page.fill('[data-group-month]', month);
      await settle(page);
      check('group: both companies are listed, each in its own currency',
        await page.locator('[data-group-company="UGX"]').count() === 1 && await page.locator('[data-group-company="KES"]').count() === 1);
      check('group: with no rates, it says so rather than converting', await page.locator('[data-group-missing-rates]').count() === 1);
      const rate = page.locator('[data-group-rate="UGX"]');
      await rate.locator('input').nth(0).fill('3700');
      await rate.locator('input').nth(1).fill('3650');
      await rate.getByRole('button', { name: 'Save UGX rates' }).click();
      await settle(page);
      const want = 'USD ' + (sales / 3700).toLocaleString('en-UG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const shown = (await page.locator('[data-group-company="UGX"] [data-value="sales"]').innerText().catch(() => '')).trim();
      check(`group: Uganda's ${month} sales are the ledger's, converted at the average rate`, sales > 0 && shown === want,
        `${shown} vs ${want} (UGX ${sales} / 3,700)`);
      const total = (await page.locator('[data-group-total]').innerText().catch(() => '')).replace(/\s+/g, ' ');
      check('group: the group total takes Uganda, and says Kenya has no rate', total.includes(want) && /1 of 2 companies: no rate for the rest/.test(total),
        total.slice(0, 160));
      check('group: the rate is kept', sql(`SELECT average_rate || '/' || closing_rate FROM group_fx_rate r JOIN company_group g ON g.id = r.group_id
                                            WHERE g.name = '${groupName}' AND r.currency = 'UGX'`) === '3700.000000/3650.000000');
      await page.screenshot({ path: `${OUT}/group-view.png`, fullPage: true });
      await page.setViewportSize({ width: 390, height: 844 });
      await settle(page);
      await page.screenshot({ path: `${OUT}/group-view-phone.png`, fullPage: true });
      await ctx.close();
    } finally {
      // Out of the group again: every later check reads the demo on its own.
      await admin.post(`/api/v1/organisation/companies/${demo}/group`, { groupName: null, reportingCurrency: null });
      if (kenya) await admin.post(`/api/v1/organisation/companies/${kenya}/group`, { groupName: null, reportingCurrency: null });
    }
  }
} finally {
  // A test company left on (a crash mid-section) would make every later
  // script's sign-in ask for a company. Only test data is named this way.
  try { sql(`UPDATE tenant SET is_active = false WHERE name LIKE 'Pilot Client %' AND is_active`); } catch { /* reported above */ }
  await browser.close();
}
console.log(`\n${pass}/${pass + fail} interaction checks pass`);
process.exit(fail ? 1 : 0);
