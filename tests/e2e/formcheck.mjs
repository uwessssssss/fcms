// =============================================================================
// Every form and every input, for every role -- the second half of the demo
// check (clickall.mjs presses the buttons; this fills the boxes).
//
// For each screen a role's sidebar offers:
//
//   LOOK      Does the page fit the window, at a desktop's width and at a
//             phone's (nothing pushed off the side)? How long did it take to
//             open? Is any drop-down empty?
//
//   TYPE      Every visible box takes what is typed into it, and keeps it.
//
//   EMPTY     Each form (the screen's own, and each pop-up its New / Add /
//             Record buttons open) is sent with nothing filled in. It must be
//             refused with words on the screen: the browser's own "fill in
//             this field", or the app's message. A save with nothing in it,
//             a server error, or no answer at all is a fault.
//
//   WRONG     A minus figure in each number box, then sent. Same rules; a
//             save is listed for a person to judge (some figures may be
//             negative), not counted as a fault.
//
// Every message that appears is read: raw errors (a code, a stack, a
// database's own words, "[object Object]", "The server refused that (400)")
// are faults, because the person on the forecourt cannot act on them.
//
// Nothing is filled in to be KEPT: the figures and the money are proved by
// the full-day tests through the API. This proves the screens answer.
//
//   BASE=... PASSWORD=... USERS=SUP01 node formcheck.mjs
// Writes out/FORMCHECK.json and out/shots/form-*.png.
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
const MAX_OPENERS = Number(process.env.MAX_OPENERS || 8);
const SKIP = /sign ?out|log ?out|switch off|delete|remove|void|revoke|temporary password|reset password|first password|close (the )?month|close [a-z]+ 20\d\d|end (all )?sessions?/i;
const OPENER = /^(\+\s*)?(new|add|record|create|log|enter|receive|issue|import|transfer|raise|take|capture|give|set|change|edit|recover|pay|post|adjust|count)\b/i;
const SUBMIT = /^(save|record|add|create|submit|post|confirm|receive|issue|pay|transfer|import|send|raise|open|apply|set|change|keep|log|enter|count|recover|adjust)\b/i;
const RAW = /Exception|Npgsql|SQLSTATE|violates|stack trace|\bat [A-Z][\w.]+\(|\[object Object\]|\bundefined\b|\bNaN\b|Invalid Date|The server refused that \(|^[A-Z][A-Z0-9_]{4,}:|Something went wrong|Cannot read properties|is not a function|Unexpected token|Failed to fetch|TypeError/m;
const safe = (s) => s.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 50) || 'home';

const report = [];
const settle = async (page) => { try { await page.waitForLoadState('networkidle', { timeout: 8000 }); } catch { /* polls */ } await page.waitForTimeout(350); };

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

// The open pop-up, if there is one; otherwise the screen.
const SCOPE_JS = () => {
  const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const pops = [...document.querySelectorAll('[role="dialog"], div.fixed.inset-0.z-50')].filter(vis);
  return pops.length ? pops[pops.length - 1] : document.querySelector('main');
};

async function scopeHandle(page) { return page.evaluateHandle(SCOPE_JS); }

// The words on the screen now, so a message that appears can be found.
async function words(page) {
  return page.evaluate(() => {
    const t = [];
    for (const el of document.querySelectorAll('main, [role="dialog"], [role="alert"], [role="status"], div.fixed')) t.push(el.innerText || '');
    return t.join('\n');
  }).catch(() => '');
}

const newLines = (before, after) => {
  const had = new Set(before.split('\n').map((s) => s.trim()));
  return [...new Set(after.split('\n').map((s) => s.trim()).filter((s) => s && !had.has(s)))];
};

// Any box the browser itself will refuse (required, min, pattern).
async function invalidBoxes(scope) {
  return scope.evaluate((root) => [...root.querySelectorAll('input, select, textarea')]
    .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && !e.disabled && !e.validity.valid; })
    .map((e) => e.getAttribute('aria-label') || e.name || e.id || e.placeholder || e.type).slice(0, 5)).catch(() => []);
}

async function findSubmit(scope) {
  return scope.evaluateHandle((root, src) => {
    const re = new RegExp(src, 'i');
    const bs = [...root.querySelectorAll('button')].filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
    return bs.find((b) => b.type === 'submit' && b.closest('form')) || bs.reverse().find((b) => re.test((b.innerText || b.getAttribute('aria-label') || '').trim())) || null;
  }, SUBMIT.source);
}

// Send the form in `scope` and say what came back.
async function send(page, scope, posts) {
  const btn = (await findSubmit(scope)).asElement();
  if (!btn) return { sent: false };
  const label = ((await btn.innerText().catch(() => '')) || '').trim().slice(0, 40);
  if (SKIP.test(label)) return { sent: false, label, skipped: true };
  const disabled = await btn.isDisabled().catch(() => false);
  const before = await words(page);
  const invalid = await invalidBoxes(scope);
  posts.length = 0;
  if (!disabled) { try { await btn.click({ timeout: 2500 }); } catch (e) { return { sent: false, label, error: e.message.split('\n')[0].slice(0, 100) }; } }
  await page.waitForTimeout(900);
  const after = await words(page);
  return { sent: true, label, disabled, invalid, posts: [...posts], fresh: newLines(before, after).slice(0, 6) };
}

function judge(kind, r) {
  // kind: EMPTY | WRONG.  Returns [fault|null, note|null].
  if (!r.sent) return [null, null];
  const raw = r.fresh.find((s) => RAW.test(s));
  if (raw) return [`${kind}: raw message on screen: "${raw.slice(0, 120)}"`, null];
  const server = r.posts.find((p) => p.status >= 500);
  if (server) return [`${kind}: server error ${server.status} on ${server.method} ${server.path}`, null];
  const saved = r.posts.find((p) => p.status >= 200 && p.status < 300);
  if (saved) return kind === 'EMPTY' ? [`EMPTY: saved with nothing filled in (${saved.method} ${saved.path})`, null]
    : kind === 'WRONG' ? [null, `WRONG: a minus figure was accepted (${saved.method} ${saved.path})`] : [null, null];
  const refused = r.posts.find((p) => p.status >= 400);
  if (r.disabled) return [null, null];                       // the button waits for the form
  if (r.invalid.length) return [null, null];                 // the browser says which box
  if (refused && r.fresh.length) return [null, null];        // the app said why
  if (refused) return [`${kind}: refused (${refused.status}) but no message on screen`, null];
  if (r.fresh.length) return [null, null];                   // the app's own check said why
  return [`${kind}: pressed "${r.label}", nothing happened and nothing said why`, null];
}

async function fillBoxes(scope, how) {
  // how: 'clear' | 'minus' | 'type'. Returns boxes that did not take typing.
  const boxes = await scope.$$('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]):not([readonly]), textarea:not([readonly])');
  const refusedTyping = [];
  for (const b of boxes) {
    if (!(await b.isVisible().catch(() => false)) || (await b.isDisabled().catch(() => true))) continue;
    const type = (await b.getAttribute('type')) || 'text';
    if (/search/i.test((await b.getAttribute('placeholder')) || '') || type === 'search') continue;
    try {
      if (how === 'clear') { await b.fill(''); continue; }
      if (how === 'minus') { if (type === 'number' || (await b.getAttribute('inputmode')) === 'decimal') await b.fill('-5'); continue; }
      const sample = type === 'number' ? '12' : type === 'date' ? '2026-12-20' : type === 'email' ? 'demo@example.com' : type === 'password' ? 'Sample-2026!' : type === 'time' ? '08:30' : type === 'month' ? '2026-12' : type === 'tel' ? '0700000000' : 'Demo';
      await b.fill(sample, { timeout: 1500 });
      const got = await b.inputValue();
      if (got !== sample && !(type === 'number' && Number(got) === Number(sample))) refusedTyping.push(`${(await b.getAttribute('aria-label')) || (await b.getAttribute('name')) || (await b.getAttribute('id')) || type} kept "${got}"`);
    } catch (e) { refusedTyping.push(`${type}: ${e.message.split('\n')[0].slice(0, 60)}`); }
  }
  return refusedTyping;
}

async function runRole(browser, user, idx) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, extraHTTPHeaders: { 'X-Forwarded-For': `10.72.${idx}.1` } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  page.on('dialog', (d) => d.dismiss().catch(() => {}));   // never agree to a confirm() by accident
  const posts = [];
  let crashes = [];
  page.on('pageerror', (e) => crashes.push(e.message.slice(0, 140)));
  page.on('response', (r) => {
    const u = r.url(); const m = r.request().method();
    if (/\/api\//.test(u) && m !== 'GET') posts.push({ method: m, path: new URL(u).pathname, status: r.status() });
  });
  const role = { user, signedIn: false, screens: [] };
  report.push(role);
  if (!(await signIn(page, user))) { console.log(`FAIL  ${user}: could not sign in`); await ctx.close(); return; }
  role.signedIn = true;
  const routes = await page.$$eval('aside a[href^="/"], nav a[href^="/"]', (as) => [...new Set(as.map((a) => a.getAttribute('href').split('#')[0]))]);
  for (const route of routes) {
    const s = { route, ms: 0, faults: [], notes: [], forms: 0 };
    role.screens.push(s);
    const open = async () => { const t = Date.now(); await page.goto(BASE + route, { waitUntil: 'domcontentloaded' }); await settle(page); return Date.now() - t; };
    crashes = [];
    try { s.ms = await open(); } catch (e) { s.faults.push(`open: ${e.message.split('\n')[0]}`); continue; }
    if (s.ms > 4000) s.notes.push(`slow to open: ${(s.ms / 1000).toFixed(1)} s`);

    // LOOK
    const fit = await page.evaluate(() => {
      const m = document.querySelector('main');
      const wide = [...(m?.querySelectorAll('table') ?? [])].filter((t) => {
        const box = t.parentElement; if (!box) return false;
        const cs = getComputedStyle(box);
        return t.scrollWidth > box.clientWidth + 2 && !/(auto|scroll)/.test(cs.overflowX) && !/(auto|scroll)/.test(getComputedStyle(box.parentElement || box).overflowX);
      }).length;
      const empties = [...document.querySelectorAll('main select')].filter((x) => { const r = x.getBoundingClientRect(); return r.width > 0 && !x.disabled && x.options.length === 0; })
        .map((x) => x.getAttribute('aria-label') || x.name || x.id || 'drop-down');
      return { page: document.documentElement.scrollWidth > window.innerWidth + 2, wide, empties };
    });
    if (fit.page) s.faults.push('LOOK: page wider than the window at 1440 px');
    if (fit.wide) s.notes.push(`LOOK: ${fit.wide} table(s) cut off at the right at 1440 px`);
    for (const e of fit.empties) s.notes.push(`LOOK: drop-down "${e}" has no choices`);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    const phone = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
    if (phone) s.notes.push('LOOK: page wider than a phone (390 px)');
    await page.screenshot({ path: path.join(OUT, `shots/form-phone-${safe(user)}-${safe(route)}.png`) }).catch(() => {});
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(200);

    // The screen's own form, then each pop-up its buttons open.
    const openers = await page.$$eval('main button', (bs, src) => {
      const re = new RegExp(src, 'i');
      return [...new Set(bs.filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && !b.disabled; })
        .map((b) => (b.innerText || b.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ')).filter((l) => re.test(l)))];
    }, OPENER.source);
    const targets = [null, ...openers.filter((l) => !SKIP.test(l)).slice(0, MAX_OPENERS)];
    for (const opener of targets) {
      const where = opener ? `"${opener}"` : 'the screen';
      try {
        let pressed = null;
        if (opener) {
          const btn = page.locator('main button').filter({ hasText: opener }).first();
          if (!(await btn.isVisible().catch(() => false))) continue;
          const before = await words(page);
          posts.length = 0;
          await btn.click({ timeout: 2500 });
          await page.waitForTimeout(900);
          pressed = { sent: true, label: opener, disabled: false, invalid: [], posts: [...posts], fresh: newLines(before, await words(page)).slice(0, 6) };
        }
        let scope = await scopeHandle(page);
        const isPopup = await scope.evaluate((el) => el.tagName !== 'MAIN').catch(() => false);
        if (opener && !isPopup) {
          // No pop-up: the button is the send of a form on the page (Record
          // shop sale), or it opened a new screen. Judge that press itself,
          // with the form as the screen first showed it.
          if (page.url().startsWith(BASE + route)) {
            const hasBoxes = await page.$$eval('main input:not([type=hidden]), main select, main textarea', (xs) => xs.filter((x) => x.getBoundingClientRect().width > 0).length);
            if (hasBoxes) {
              s.forms++;
              const [f, n] = judge('AS SHOWN', pressed);
              if (f) s.faults.push(`${f} in ${where}`);
              if (n) s.notes.push(`${n} in ${where}`);
            }
          }
          await open();
          continue;
        }
        const boxCount = await scope.evaluate((root) => [...root.querySelectorAll('input:not([type=hidden]), select, textarea')].filter((x) => x.getBoundingClientRect().width > 0).length).catch(() => 0);
        if (!boxCount) { if (opener) { await page.keyboard.press('Escape').catch(() => {}); await open(); } continue; }
        s.forms++;

        // TYPE
        const typed = await fillBoxes(scope, 'type');
        for (const t of typed) s.faults.push(`TYPE in ${where}: box ${t}`);
        // EMPTY (only where clearing changes nothing kept: a pop-up, or the screen's own form)
        await fillBoxes(scope, 'clear');
        const r1 = await send(page, scope, posts);
        const [f1, n1] = judge('EMPTY', r1);
        if (f1) s.faults.push(`${f1} in ${where}`);
        if (n1) s.notes.push(`${n1} in ${where}`);
        if (r1.sent && (f1 || r1.fresh.length)) await page.screenshot({ path: path.join(OUT, `shots/form-${safe(user)}-${safe(route)}-${safe(opener || 'screen')}-empty.png`), fullPage: true }).catch(() => {});
        // WRONG -- only if the form is still there
        scope = await scopeHandle(page);
        const hasNumber = await scope.evaluate((root) => !!root.querySelector('input[type=number], input[inputmode=decimal]')).catch(() => false);
        if (hasNumber && (await scope.evaluate((el) => !!el.isConnected).catch(() => false))) {
          await fillBoxes(scope, 'minus');
          const r2 = await send(page, scope, posts);
          const [f2, n2] = judge('WRONG', r2);
          if (f2) s.faults.push(`${f2} in ${where}`);
          if (n2) s.notes.push(`${n2} in ${where}`);
        }
        for (const m of [...(r1.fresh || [])]) if (!RAW.test(m)) s.messages = [...(s.messages || []), m].slice(0, 12);
      } catch (e) {
        s.faults.push(`could not work ${where}: ${e.message.split('\n')[0].slice(0, 110)}`);
      }
      await page.keyboard.press('Escape').catch(() => {});
      try { await open(); } catch { /* next */ }
    }
    for (const c of [...new Set(crashes)]) s.faults.push(`crash: ${c}`);
    const tag = s.faults.length ? 'FAIL' : s.notes.length ? 'NOTE' : 'PASS';
    console.log(`${tag}  ${user} ${route}: ${s.forms} form(s), ${(s.ms / 1000).toFixed(1)} s${s.faults.length ? ' -- ' + JSON.stringify(s.faults).slice(0, 500) : ''}${s.notes.length ? ' ~~ ' + JSON.stringify(s.notes).slice(0, 300) : ''}`);
  }
  await ctx.close();
}

const browser = await chromium.launch();
try {
  for (let i = 0; i < USERS.length; i += 2) await Promise.all(USERS.slice(i, i + 2).map((u, j) => runRole(browser, u, i + j)));
} finally {
  await browser.close();
}
fs.writeFileSync(path.join(OUT, 'FORMCHECK.json'), JSON.stringify(report, null, 2));
const screens = report.flatMap((r) => r.screens);
console.log(`\nFORMCHECK: ${report.filter((r) => r.signedIn).length}/${report.length} roles signed in, ${screens.length} screens, ${screens.reduce((a, x) => a + x.forms, 0)} forms tried, ${screens.filter((x) => x.faults.length).length} screens with faults, ${screens.filter((x) => x.notes.length).length} with notes`);
process.exit(0);
