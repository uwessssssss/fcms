// =============================================================================
// A shift opened, handed over and closed THROUGH THE SCREENS, as a supervisor.
//
// Shift Operations: open with no totals typed (both meters carried), hand a
// nozzle over on both meters. Shift Closure: both closing meters, the dips,
// "check with the server", hand in exactly the cash each statement expects,
// close. Then the database must hold a balanced close.
//
//   BASE=... API=... PASSWORD=... PGDATABASE=fcms node closeflow.mjs
// Run after e2e.mjs and values.mjs (it closes a shift in the demo).
// =============================================================================
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const BASE = (process.env.BASE || 'http://localhost:3000').replace(/\/$/, '');
const PASSWORD = process.env.PASSWORD || 'Demo-2026!';
const OUT = path.resolve(process.env.OUT || 'out');
fs.mkdirSync(path.join(OUT, 'shots'), { recursive: true });
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail: String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  close screen: ${name}${detail ? ' -- ' + detail : ''}`);
};
const sql = (q) => execFileSync('psql', ['-d', process.env.PGDATABASE || 'fcms', '-X', '-At', '-F', '|', '-c', q],
  { encoding: 'utf8', env: { ...process.env, PGTZ: 'Africa/Kampala' } }).trim();
const num = (s) => Number(String(s).replace(/[^0-9.\-]/g, ''));

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, extraHTTPHeaders: { 'X-Forwarded-For': '10.50.0.1' } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const settle = async () => { try { await page.waitForLoadState('networkidle', { timeout: 15000 }); } catch { /* polls */ } await page.waitForTimeout(700); };
const shot = (n) => page.screenshot({ path: path.join(OUT, `shots/close-flow-${n}.png`), fullPage: true }).catch(() => {});
// The same moment at phone width: supervisors close on phones.
const phoneShot = async (n) => {
  await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(400);
  await shot(`phone-${n}`);
  await page.setViewportSize({ width: 1440, height: 900 }); await page.waitForTimeout(200);
};
const toast = async (re) => { try { await page.getByText(re).first().waitFor({ timeout: 15000 }); return true; } catch { return false; } };

try {
  await page.goto(BASE + '/sign-up-login-screen', { waitUntil: 'domcontentloaded' });
  await page.fill('#email', 'SUP01'); await page.fill('#password', PASSWORD); await page.click('button[type="submit"]');
  await page.waitForURL((u) => !u.pathname.startsWith('/sign-up-login-screen'), { timeout: 20000 });

  const site = sql(`SELECT site_id FROM staff WHERE employee_no = 'SUP01'`);
  const tanks = sql(`SELECT id || '|' || code FROM tank WHERE site_id = '${site}' AND is_active ORDER BY code`).split('\n').map((l) => l.split('|'));
  const lastDip = (t) => Number(sql(`SELECT round(product_litres, 1) FROM dip_reading WHERE tank_id = '${t}' AND context = 'SHIFT_CLOSE' ORDER BY captured_at DESC, id DESC LIMIT 1`));
  const atts = sql(`SELECT id FROM staff WHERE site_id = '${site}' AND role = 'ATTENDANT' AND is_active ORDER BY employee_no LIMIT 3`).split('\n');

  // ---- open -------------------------------------------------------------------
  await page.goto(BASE + '/shift-operations', { waitUntil: 'domcontentloaded' }); await settle();
  check('Shift Operations offers to open a shift', await page.getByText('Open a shift', { exact: true }).count() > 0);
  await page.getByLabel('Which shift').selectOption('NIGHT');
  for (const [id, code] of tanks) {
    // What is in the ground: the tank's last closing dip, as a supervisor dips it.
    await page.locator('label', { hasText: code }).locator('input[type="number"]').first().fill(String(lastDip(id)));
  }
  const rosterSelects = page.locator('select', { has: page.locator('option', { hasText: 'Nobody' }) });
  await rosterSelects.nth(0).selectOption(atts[0]);
  await rosterSelects.nth(1).selectOption(atts[1]);
  await shot('1-open-filled');
  await page.getByRole('button', { name: 'Open the shift' }).click();
  check('the shift opens with no meter totals typed', await toast(/shift open since/i), errors.slice(-1)[0] || '');
  await settle(); await shot('2-opened');
  // The open shift shows its roster: who holds each nozzle, from which readings.
  check('the open shift shows who holds each nozzle', await page.locator('[data-forecourt-now] tbody tr').first().count() > 0
    && (await page.locator('[data-forecourt-now]').innerText()).includes('On the forecourt now'));
  const shiftId = sql(`SELECT id FROM shift WHERE site_id = '${site}' AND state = 'OPEN'`);
  check('both meters were carried into the opening', sql(`SELECT count(*) FROM meter_reading WHERE shift_id = '${shiftId}' AND is_opening AND electronic_totalizer IS NULL`) === '0');

  // ---- hand over --------------------------------------------------------------
  const [asgA, openManual, openElec, nzA] = sql(`SELECT na.id || '|' || mr.volume_totalizer || '|' || mr.electronic_totalizer || '|' || na.nozzle_id
      FROM nozzle_assignment na JOIN meter_reading mr ON mr.assignment_id = na.id AND mr.is_opening
      JOIN nozzle n ON n.id = na.nozzle_id WHERE na.shift_id = '${shiftId}' ORDER BY n.code LIMIT 1`).split('|');
  await page.locator('select', { has: page.locator('option', { hasText: 'Who is handing over...' }) }).selectOption(asgA);
  await page.locator('select', { has: page.locator('option', { hasText: 'Taking over...' }) }).selectOption(atts[2]);
  await page.getByPlaceholder('Manual meter at handover').fill((Number(openManual) + 15).toFixed(1));
  await page.getByPlaceholder('Electronic meter at handover').fill((Number(openElec) + 15.2).toFixed(2));   // as typed off the head: two places
  await shot('3-handover-filled');
  const handReply = page.waitForResponse((r) => r.url().includes('/api/forecourt/handover'), { timeout: 15000 })
    .then(async (r) => `${r.status()} ${(await r.text()).slice(0, 200)}`).catch(() => 'no request was sent');
  await page.getByRole('button', { name: 'Record handover' }).click();
  const reply = await handReply;
  await toast(/Handover recorded/i);
  await shot('3b-handover-result');
  const handed = sql(`SELECT count(*) FROM nozzle_assignment WHERE shift_id = '${shiftId}' AND nozzle_id = '${nzA}'`);
  check('the handover is recorded on both meters', reply.startsWith('200') && handed === '2', `${reply.slice(0, 80)}; ${handed} holdings on the nozzle`);
  await settle();

  // ---- a truck, by the company's rule (810) ------------------------------------
  // Note 5,000 L at 20 C; the dips rise 4,950 L and 20 L are sold during the
  // offload: 4,970 L went in, 30 L short, owed by the transporter at cost.
  const [truckTank] = tanks[0];
  const truckGrade = sql(`SELECT p.code FROM tank t JOIN product p ON p.id = t.product_id WHERE t.id = '${truckTank}'`);
  const truckBefore = lastDip(truckTank);
  const truckNote = `DN-E2E-${Date.now() % 1000000}`;
  await page.goto(BASE + '/inventory/deliveries', { waitUntil: 'domcontentloaded' }); await settle();
  await page.getByRole('button', { name: 'Record delivery' }).first().click();
  await page.waitForTimeout(300);
  await page.getByText('Record new delivery', { exact: true }).waitFor({ timeout: 10000 });
  // The form's own selects: the only ones offering a supplier and a fuel grade.
  await page.locator('select', { has: page.locator('option', { hasText: 'Choose the supplier' }) }).first().selectOption({ index: 1 });
  await page.locator('select', { has: page.locator('option', { hasText: 'AGO (Diesel)' }) }).first()
    .selectOption({ label: truckGrade === 'AGO' ? 'AGO (Diesel)' : 'PMS (Petrol)' });
  await page.getByPlaceholder('e.g. 4200').fill('4000');
  await page.getByPlaceholder('e.g. UAX 123K').fill('UBK 777E');
  await page.getByPlaceholder('As printed on the note').fill(truckNote);
  // (840) Chosen from the company's list.
  await page.getByLabel('Transporter', { exact: true }).selectOption({ label: 'Lakeside Haulage' });
  await page.getByPlaceholder('Litres at 20°C, as printed').fill('5000');
  await page.getByPlaceholder('Tank level before').fill(String(truckBefore));
  await page.getByPlaceholder('Tank level after').fill(String(truckBefore + 4950));
  await page.getByPlaceholder('0 if its pumps were stopped').fill('20');
  await page.waitForTimeout(300);
  const truckSaid = await page.locator('[data-truck-result]').innerText().catch(() => '');
  check('the form says a truck\'s loss and who owes it, as it is typed',
    /Loss of 30(\.0)? L/.test(truckSaid) && /Lakeside Haulage owes the 30/.test(truckSaid), truckSaid.replace(/\s+/g, ' ').slice(0, 160));
  await shot('3c-truck-form');
  // The form's save button: it comes before the page's own button, which is under the overlay.
  await page.getByRole('button', { name: 'Record delivery' }).first().click();
  await toast(/into the tank/i);
  await settle();
  const booked = sql(`SELECT fm.litres || '|' || COALESCE((SELECT SUM(l.amount) FROM gl_journal j JOIN gl_line l ON l.journal_id = j.id
                        JOIN gl_account a ON a.id = l.account_id
                       WHERE j.source = 'fuel_movement' AND j.source_id = fm.id::text AND a.code = '1180'), 0)
                       FROM fuel_movement fm JOIN delivery_line dl ON dl.id = fm.delivery_line_id
                       JOIN delivery d ON d.id = dl.delivery_id WHERE d.delivery_note_no = '${truckNote}'`);
  const [inStock, owed] = booked.split('|').map(Number);
  check('a short truck: stock takes what went in, the transporter owes the rest at cost',
    inStock === 4970 && owed === 120000, `${inStock} L into stock, transporter owes ${owed}`);
  await page.goto(BASE + '/inventory/deliveries?tab=trucks', { waitUntil: 'domcontentloaded' }); await settle();
  await page.getByRole('button', { name: 'Truck statement' }).click().catch(() => undefined);
  // The statement loads from the server: wait for the truck, not a fixed
  // 500 ms, which a slow runner missed (CI, 16 Dec 2026).
  const stmt = page.locator('[data-truck="UBK777E"]');
  await stmt.first().waitFor({ timeout: 10000 }).catch(() => undefined);
  const stmtText = (await stmt.count()) ? await stmt.first().innerText() : '';
  check('the truck statement shows the truck, its loss and what is owed', /30/.test(stmtText) && /120,000/.test(stmtText),
    stmtText.replace(/\s+/g, ' ').slice(0, 160));
  await shot('3d-truck-statement');

  // ---- close: meters ----------------------------------------------------------
  await page.goto(BASE + '/shift-closure', { waitUntil: 'domcontentloaded' }); await settle();
  const rows = page.locator('main table tbody tr', { has: page.locator('input[type="number"]') });
  const nRows = await rows.count();
  check('the close lists every nozzle held now', nRows === 2, `${nRows} rows`);
  // A reading below its opening is said under the row as it is typed, not at Close.
  {
    const cells = rows.nth(0).locator('td');
    const om = num(await cells.nth(6).innerText());
    await cells.nth(7).locator('input').fill(String(om - 5));
    await page.waitForTimeout(300);
    const live = page.locator('main [data-live-issue="error"]').first();
    const said = (await live.count()) ? await live.innerText() : '';
    check('a reading below its opening is flagged as it is typed', /below its opening/.test(said), said.slice(0, 90));
  }
  for (let i = 0; i < nRows; i++) {
    const cells = rows.nth(i).locator('td');
    const oe = num(await cells.nth(3).innerText()), om = num(await cells.nth(6).innerText());
    await cells.nth(4).locator('input').fill(String(Math.round((oe + 15.3) * 100) / 100));
    await cells.nth(7).locator('input').fill(String(om + 15));
  }
  await page.waitForTimeout(300);
  const badges = await rows.locator('td').nth(9).allInnerTexts().catch(() => []);
  const firstBadge = nRows ? await rows.nth(0).locator('td').nth(9).innerText() : '';
  check('the meter difference shows on screen, inside 1 L', /\+0\.30\s*L/.test(firstBadge), firstBadge || badges.join(','));
  // The step says it is done, and the figures it feeds appear only now.
  // One journey across the three shift screens: this one is "close", and the
  // bar names the shift that is open.
  const bar = page.locator('[data-shift-journey]');
  check('the shift bar marks this screen as closing the shift', (await bar.getAttribute('data-shift-journey').catch(() => null)) === 'close');
  check('the shift bar names the open shift', (await page.locator('[data-shift-open]').getAttribute('data-shift-open').catch(() => '')) === shiftId);
  check('the shift bar links to the other two', await bar.locator('a[href="/shift-operations"]').count() === 1 && await bar.locator('a[href="/shift-closure/reports"]').count() === 1);
  const meterStep = await page.locator('[data-step="meters"]').innerText();
  check('the meter step says every nozzle is read', /All read/.test(meterStep), meterStep.replace(/\s+/g, ' '));
  check('the tank gain or loss waits for the dips', /after the meters and dips/.test(await page.locator('main').innerText()));
  await shot('4-meters'); await phoneShot('4-meters');

  // ---- close: who held what, and figures that open their cause -----------------
  await page.locator('[data-step="attendants"]').click(); await page.waitForTimeout(300);
  const holders = await page.locator('[data-holder]').allInnerTexts();
  const dbHolders = sql(`SELECT s.full_name FROM nozzle_assignment na JOIN staff s ON s.id = na.attendant_id JOIN nozzle n ON n.id = na.nozzle_id
                          WHERE na.shift_id = '${shiftId}' AND na.state = 'ACTIVE' ORDER BY n.code`).split('\n');
  check('each nozzle names its own holder, after a handover too',
    holders.length === dbHolders.length && dbHolders.every((h) => holders.includes(h)), `${holders.join(', ')} vs ${dbHolders.join(', ')}`);
  check('the allocation offers no change it would not save', await page.locator('main select').filter({ hasText: 'Select Attendant' }).count() === 0);
  await page.locator('[data-step="gainloss"]').click(); await page.waitForTimeout(300);
  // Every line of what is left opens the step that does it (seven since 1220: tanks past tolerance explained).
  const left = await page.locator('[data-close-checklist] li button').count();
  check('the close lists what is left, each line a way to do it', left === 7, `${left} lines`);
  await page.locator('[data-opens][aria-label^="Litres through the meters"]').click();
  await page.waitForTimeout(300);
  check('the meter total opens the meters behind it', await page.locator('main table th', { hasText: 'Close manual' }).count() > 0);
  await shot('4b-holders');

  // ---- close: dips --------------------------------------------------------------
  // Close pressed too early is not a dead button: it goes to the first thing left.
  await page.getByRole('button', { name: 'Close shift' }).first().click(); await page.waitForTimeout(400);
  const nowAt = await page.locator('[data-step][aria-current="step"]').getAttribute('data-step').catch(() => null);
  check('Close pressed too early goes to the first thing left (the dips)', nowAt === 'dippings', String(nowAt));
  if (nowAt !== 'dippings') { await page.locator('[data-step="dippings"]').click(); await settle(); }
  for (const [id, code] of tanks) {
    const out = Number(sql(`SELECT COALESCE(SUM(15), 0) FROM nozzle_assignment na JOIN nozzle n ON n.id = na.nozzle_id
                              WHERE na.shift_id = '${shiftId}' AND n.tank_id = '${id}'`));   // 15 L per holding
    // The ground, less what the meters let out, plus what the truck put in (4,970 L).
    const dip = Math.round((lastDip(id) - out + (id === truckTank ? 4970 : 0)) * 10) / 10;
    await page.locator('main tr', { hasText: code }).locator('input[type="number"]').first().fill(String(dip));
  }
  await page.waitForTimeout(300);
  const dipStep = await page.locator('[data-step="dippings"]').innerText();
  check('the dip step says every tank is dipped', /All dipped/.test(dipStep), dipStep.replace(/\s+/g, ' '));
  // Meters and dips in, but no verdict until the server has checked: the
  // screen's own estimate cannot see a handed-over attendant's litres.
  const glCard = await page.locator('main').getByText('Tank gain or loss', { exact: true }).locator('..').innerText().catch(() => '');
  check('no gain or loss is shown before the server has checked', /after the check/.test(glCard), glCard.replace(/\s+/g, ' '));
  await shot('5-dips'); await phoneShot('5-dips');

  // ---- close: cash --------------------------------------------------------------
  await page.locator('[data-step="sales"]').click(); await settle();
  const names = sql(`SELECT string_agg(full_name, '|' ORDER BY full_name) FROM staff WHERE id IN ('${atts.join("','")}')`).split('|');
  const card = (name) => page.locator('main div.rounded-lg.border.p-3', { hasText: name }).first();
  for (const nm of names) await card(nm).getByLabel(/Cash still held/).fill('0');
  await page.getByRole('button', { name: 'Check the numbers with the server' }).click(); await settle();
  const expected = {};
  for (const nm of names) {
    const st = card(nm).locator('[data-statement]');
    const line = st.locator('div', { hasText: '= cash expected now' }).last();
    expected[nm] = (await line.count()) ? num((await line.innerText()).split('now')[1]) : NaN;
  }
  check('each attendant\'s statement shows the cash expected', names.every((n) => Number.isFinite(expected[n]) && expected[n] > 0),
    names.map((n) => `${n}: ${expected[n]}`).join('; '));
  check('handing in nothing reads as short, not balanced', await page.locator('main [data-statement]', { hasText: 'Short' }).count() === names.length);
  await shot('6-statements-short'); await phoneShot('6-statements-short');
  for (const nm of names) await card(nm).getByLabel(/Cash still held/).fill(String(expected[nm]));
  await page.getByRole('button', { name: 'Check the numbers with the server' }).click(); await settle();
  const balanced = await page.locator('main [data-statement]', { hasText: 'Balances' }).count();
  check('handing in exactly the expected cash balances every attendant', balanced === names.length, `${balanced} of ${names.length}`);
  const progress = await page.locator('[data-close-progress]').innerText().catch(() => '');
  check('with everything in, the screen says the shift can close', /The shift can close/.test(progress), progress.slice(0, 80));
  await shot('7-statements-balanced');

  // ---- (1320) the last transaction on a till, typed on the close screen ----------
  {
    const box = page.locator('[data-channel-cutoffs]');
    const row = box.locator('tr[data-cutoff]').filter({ hasText: /MTN/i }).first();
    check('the close screen asks for the last transaction on each terminal and till',
      await box.count() === 1 && await box.locator('tr[data-cutoff]').count() > 0, `${await box.locator('tr[data-cutoff]').count()} rows`);
    await row.getByLabel(/last transaction ID/).fill('CF-MP-0042');
    await row.getByLabel(/amount of the last transaction/).fill('7500');
    await row.getByRole('button', { name: 'Save' }).click();
    check('saving it says so', await toast(/last transaction saved/i));
    const saved = sql(`SELECT c.last_txn_ref || '|' || c.last_txn_amount FROM shift_channel_cutoff c
                         JOIN payment_channel pc ON pc.id = c.channel_id WHERE c.shift_id = '${shiftId}' AND pc.code = 'MTN_MOMO'`);
    check('the till\'s last transaction is in the database as typed', saved === 'CF-MP-0042|7500.00', saved || 'nothing saved');
    await shot('7b-last-transactions'); await phoneShot('7b-last-transactions');
  }

  // ---- close ----------------------------------------------------------------------
  await page.getByRole('button', { name: 'Close shift' }).first().click();
  await page.waitForTimeout(500);
  // The dialog's own button: the page's header button sits under the overlay.
  const dialog = page.locator('div.rounded-2xl', { has: page.getByText('Close this shift?', { exact: true }) }).first();
  // The dips fell by exactly what the meters let out, handover included, so the
  // gain/loss the supervisor confirms is about nothing. The screen's own
  // estimate, blind to the first holder's litres, said -15 L.
  const glLine = (await dialog.innerText()).match(/Tank gain or loss\s*([+-]?[\d.,]+)/);
  const gl = glLine ? Number(glLine[1].replace(/,/g, '')) : NaN;
  check('the confirm shows the server\'s gain/loss, handover included', Math.abs(gl) < 1, glLine ? glLine[0] : 'no gain/loss line');
  await dialog.getByRole('button', { name: 'Close shift' }).click();
  await page.waitForTimeout(4000); await settle(); await shot('8-closed'); await phoneShot('8-closed');
  const state = sql(`SELECT state FROM shift WHERE id = '${shiftId}'`);
  check('the shift closes from the screen', state === 'DECLARED', state);
  // After the close: the screen says what happened and links to where it lives.
  const report = page.locator('[data-after-close] a', { hasText: "Open this shift's report" });
  const href = (await report.count()) ? await report.getAttribute('href') : '';
  check('after the close, a link opens this shift\'s own report', !!href && href.includes(`shift=${shiftId}`), href || 'no link');
  check('the closure screen keeps no expense form that is never saved', await page.getByRole('button', { name: 'Add' }).count() === 0);
  // :enabled, not :not([disabled]): a disabled fieldset disables its inputs
  // without giving each one the attribute.
  const editable = await page.locator('main input[type="number"]:enabled').count();
  check('a closed shift is read, not edited', editable === 0, `${editable} boxes still take typing`);
  check('nobody is short or over', sql(`SELECT count(*) FROM money_movement WHERE shift_id = '${shiftId}' AND settlement IN ('SHORTAGE','OVERAGE')`) === '0');
  const div = sql(`SELECT string_agg(divergence_litres::text, ',' ORDER BY id) FROM meter_event WHERE shift_id = '${shiftId}'`);
  check('every holding records both meters, within 1 L', div.split(',').length === 3 && div.split(',').every((x) => Math.abs(Number(x)) <= 1), div);
  check('no screen crashed on the way', errors.length === 0, errors.slice(0, 2).join(' | '));
} catch (e) {
  check('the close flow ran to the end', false, e.message.split('\n')[0]);
  await shot('9-stopped');
}
await browser.close();
fs.writeFileSync(path.join(OUT, 'CLOSEFLOW.json'), JSON.stringify(results, null, 2));
const failed = results.filter((x) => !x.ok).length;
console.log(`\n${results.length - failed}/${results.length} close-screen checks pass`);
process.exit(failed ? 1 : 0);
