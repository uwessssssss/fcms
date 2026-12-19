const path = require('path'), fs = require('fs');
const REPO = path.resolve(__dirname, '..', '..');
const ts = (() => { for (const p of [path.join(REPO, 'web', 'node_modules', 'typescript'),
  path.join(require('child_process').execSync('npm root -g').toString().trim(), 'typescript')]) {
  try { return require(p); } catch {} } throw new Error('TypeScript not found: run npm install in web/'); })();
const src = fs.readFileSync(path.join(REPO, 'web', 'src', 'lib', 'api.ts'), 'utf8');
const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const store = {}; global.sessionStorage = { getItem: k => store[k] ?? null, setItem: (k, v) => store[k] = v, removeItem: k => delete store[k] };
global.window = global;
// The browser's window is an EventTarget: the client announces a session that
// has ended with window.dispatchEvent. Without it here that line threw, and
// this check had failed unseen (the runner's pipe hid the exit code).
const events = new EventTarget();
global.dispatchEvent = (e) => events.dispatchEvent(e);
global.addEventListener = (...a) => events.addEventListener(...a);
global.removeEventListener = (...a) => events.removeEventListener(...a);

// A server with the REAL middleware's rules: a key is stored only on success;
// same key + same body replays; same key + different body is refused.
const recorded = new Map(), sales = [];
let script = [];                 // queued outcomes: 'ok' | 'net' | 500 | 422 | 'reply-lost'
global.fetch = async (url, init) => {
  const key = init.headers['Idempotency-Key'], body = init.body ?? '';
  const outcome = script.length ? script.shift() : 'ok';
  if (outcome === 'net') throw new TypeError('network down');
  if (key && recorded.has(key)) {
    const r = recorded.get(key);
    if (r.body !== body) return new Response(JSON.stringify({ code: 'IDEMPOTENCY_KEY_REUSED', message: 'x' }), { status: 409 });
    return new Response(JSON.stringify(r.reply), { status: 200 });          // replay
  }
  if (outcome === 'bad-password') return new Response(JSON.stringify({ code: 'INVALID_CREDENTIALS', message: 'That employee number or password is not right.' }), { status: 401 });
  if (outcome === 'temp-password') return new Response(JSON.stringify({ code: 'PASSWORD_CHANGE_REQUIRED', message: 'x' }), { status: 403 });
  if (outcome === 'headers') return new Response(JSON.stringify(init.headers), { status: 200 });
  if (outcome === 'expired') return new Response(JSON.stringify({ code: 'UNAUTHENTICATED', message: 'x' }), { status: 401 });
  if (typeof outcome === 'number') return new Response(JSON.stringify({ code: 'E', message: 'refused' }), { status: outcome });
  sales.push(JSON.parse(body || '{}'));
  const reply = { id: sales.length };
  if (key) recorded.set(key, { body, reply });
  if (outcome === 'reply-lost') throw new TypeError('reply lost');         // saved, but the client never hears
  return new Response(JSON.stringify(reply), { status: 200 });
};
// The client's own imports, compiled the same way (lib/workingSite since 2026-11).
const local = (name) => {
  const src2 = fs.readFileSync(path.join(REPO, 'web', 'src', 'lib', name.replace('./', '') + '.ts'), 'utf8');
  const js2 = ts.transpileModule(src2, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const mod = { exports: {} }; new Function('module', 'exports', 'require', js2)(mod, mod.exports, require); return mod.exports;
};
const req = (n) => (n.startsWith('./') ? local(n) : require(n));
const m = { exports: {} }; new Function('module', 'exports', 'require', 'process', js)(m, m.exports, req, { env: {} });
const { api } = m.exports;

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };
const sale = { customer: 'C1', litres: 100 };
const attempt = async (fn) => { try { return { ok: await fn() }; } catch (e) { return { err: e }; } };

(async () => {
  // 1. The bug that started this: two genuine, identical credit sales.
  await api.post('/s', sale, { submission: 'credit-sale:S1' });
  await api.post('/s', sale, { submission: 'credit-sale:S1' });
  check('two identical sales are two sales', sales.length === 2, `(recorded ${sales.length})`);

  // 2. ...and the OLD way: a key built from the content.
  sales.length = 0;
  await api.post('/s', sale, { idempotencyKey: 'credit-S1-C1-100' });
  await api.post('/s', sale, { idempotencyKey: 'credit-S1-C1-100' });
  check('(old content key) the second sale was dropped - confirming the bug', sales.length === 1, `(recorded ${sales.length})`);

  // 3. Network down: nothing reached the server; the retry must be the SAME save.
  sales.length = 0; script = ['net'];
  const r3 = await attempt(() => api.post('/s', sale, { submission: 'x3' }));
  await api.post('/s', sale, { submission: 'x3' });
  check('a retry after the network failed records once', sales.length === 1, `(recorded ${sales.length})`);
  check('...and says a retry is safe', /safe to try again/.test(r3.err?.message ?? ''));

  // 4. The reply was lost AFTER the server saved: the retry must replay, not re-save.
  sales.length = 0; script = ['reply-lost'];
  await attempt(() => api.post('/s', sale, { submission: 'x4' }));
  const r4 = await api.post('/s', sale, { submission: 'x4' });
  check('a retry after a lost reply does not save twice', sales.length === 1, `(recorded ${sales.length})`);
  check('...and returns the first save\'s answer', r4?.id === 1);

  // 5. Lost reply, then the person EDITS the form before retrying.
  sales.length = 0; script = ['reply-lost'];
  await attempt(() => api.post('/s', sale, { submission: 'x5' }));
  const r5 = await attempt(() => api.post('/s', { ...sale, litres: 120 }, { submission: 'x5' }));
  check('an edited retry after a lost reply is refused, not saved twice', sales.length === 1 && r5.err?.code === 'ALREADY_SAVED', `(recorded ${sales.length}, ${r5.err?.code})`);
  await api.post('/s', { ...sale, litres: 120 }, { submission: 'x5' });
  check('...and the next save after that is a new one', sales.length === 2, `(recorded ${sales.length})`);

  // 6. Server errors keep the key; a validation refusal lets a corrected save through.
  sales.length = 0; script = [500];
  await attempt(() => api.post('/s', sale, { submission: 'x6' }));
  await api.post('/s', sale, { submission: 'x6' });
  check('a retry after a server error records once', sales.length === 1);
  sales.length = 0; script = [422];
  await attempt(() => api.post('/s', { litres: -1 }, { submission: 'x7' }));
  await api.post('/s', { litres: 50 }, { submission: 'x7' });
  check('a corrected save after a refusal goes through', sales.length === 1);

  // 7. Two different saves in flight never share a key.
  sales.length = 0;
  await Promise.all([api.post('/s', sale, { submission: 'dip:S1' }), api.post('/s', sale, { submission: 'pump-test:S1' })]);
  check('different named saves are independent', sales.length === 2);

  // 8. Honest messages when there is no key at all.
  script = ['net'];
  const r8 = await attempt(() => api.post('/s', sale));
  check('with no key, a failure does not claim a retry is safe', /may or may not/.test(r8.err?.message ?? ''));

  // 9. Reads carry no key.
  let hdr; const f0 = global.fetch; global.fetch = async (u, i) => { hdr = i.headers; return new Response('[]', { status: 200 }); };
  await api.get('/r'); global.fetch = f0;
  check('a read sends no idempotency key', !('Idempotency-Key' in hdr));

  // The session is an HttpOnly cookie: every request sends it, carries the web
  // app's own header (the API's CSRF check), and no request carries a token.
  let init0; const f1 = global.fetch; global.fetch = async (u, i) => { init0 = i; return new Response('[]', { status: 200 }); };
  await api.post('/w', { a: 1 }); global.fetch = f1;
  check('a request sends the session cookie', init0.credentials === 'include', `(credentials ${init0.credentials})`);
  check('a request carries the web app header the API checks against forgery', init0.headers['X-FCMS-Client'] === 'web');
  check('no request carries a token script could read', !('Authorization' in init0.headers));
  check('the page stores no token', !Object.keys(store).some((k) => /token/i.test(k)), `(stored: ${Object.keys(store).join(',')})`);

  // A wrong password is a 401 but not the end of a session.
  const { setSignedIn, isSignedIn } = m.exports;
  setSignedIn(true);
  script = ['bad-password'];
  const bp = await api.post('/api/auth/login', { u: 1 }).catch((err) => ({ err }));
  check('a wrong password says so - not "your session has ended"', bp.err?.code === 'INVALID_CREDENTIALS', `(code ${bp.err?.code})`);
  check('...and does not throw away a session', isSignedIn() === true);
  script = ['expired'];
  const ex = await api.get('/api/anything').catch((err) => ({ err }));
  check('a real 401 still ends the session', ex.err?.code === 'SESSION_ENDED' && isSignedIn() === false, `(code ${ex.err?.code})`);

  // 1120: a poll is marked so the server does not count it as use; a
  // temporary password sends the person to change it, and keeps the session.
  script = ['headers'];
  const bg = await api.get('/api/v1/dashboard/alerts', { background: true });
  script = ['headers'];
  const fg = await api.get('/api/v1/dashboard/alerts');
  check('the bell\'s poll is marked as background; a person\'s request is not',
    bg['X-FCMS-Background'] === '1' && fg['X-FCMS-Background'] === undefined);
  setSignedIn(true);
  let went = null; global.location = { pathname: '/', assign: (u) => { went = u; } };
  script = ['temp-password'];
  const tp = await api.get('/api/anything').catch((err) => ({ err }));
  check('a temporary password goes to /change-password and keeps the session',
    tp.err?.code === 'PASSWORD_CHANGE_REQUIRED' && went === '/change-password' && isSignedIn() === true, `(code ${tp.err?.code}, went ${went})`);

  // OFFLINE (lib/outbox, status review of 19 Dec 2026): a forecourt entry
  // kept on the device, sent later under its own key, refusals kept.
  const ls = {}; global.localStorage = { getItem: k => ls[k] ?? null, setItem: (k, v) => ls[k] = String(v), removeItem: k => delete ls[k] };
  ls.forecourt_auth_user = JSON.stringify({ staffId: 'S-A', name: 'Sup A' });
  const ob = local('./outbox');
  const SHIFT = '11111111-2222-4333-8444-555555555555';
  const csale = `/api/credit/shifts/${SHIFT}/sales`;
  sales.length = 0; recorded.clear();
  script = ['net'];
  const k1 = await attempt(() => api.post(csale, { v: 'A1', litres: 10 }, { submission: `credit-sale:${SHIFT}` }));
  check('offline: a credit sale with no connection is kept, and says so', k1.err?.code === 'SAVED_OFFLINE' && ob.readOutbox().length === 1, `(code ${k1.err?.code}, kept ${ob.readOutbox().length})`);
  script = ['net'];
  await attempt(() => api.post(csale, { v: 'A1', litres: 10 }, { submission: `credit-sale:${SHIFT}` }));
  const keys = ob.readOutbox().map((e) => e.key);
  check('offline: a second, identical sale is a second entry with its own key', keys.length === 2 && keys[0] !== keys[1]);
  let calls = 0; const realFetch = global.fetch; global.fetch = async (...a) => { calls++; return realFetch(...a); };
  // Node 21+ has its own read-only navigator: replace it for the test
  const setOnline = (v) => Object.defineProperty(globalThis, 'navigator', { value: { onLine: v }, configurable: true, writable: true });
  setOnline(false);
  const k3 = await attempt(() => api.post(`/api/forecourt/shifts/${SHIFT}/pump-tests`, { litres: 20 }, { submission: `pump-test:${SHIFT}` }));
  check('offline: when the device knows it is offline, nothing is tried; it is kept', k3.err?.code === 'SAVED_OFFLINE' && calls === 0 && ob.readOutbox().length === 3, `(calls ${calls})`);
  setOnline(true);
  script = ['net'];
  const k4 = await attempt(() => api.post(`/api/shifts/${SHIFT}/close`, { x: 1 }, { submission: `close:${SHIFT}` }));
  check('offline: a shift close is not kept (it needs the server at that moment)', k4.err?.code === 'NO_CONNECTION' && ob.readOutbox().length === 3, `(code ${k4.err?.code})`);
  const k5 = await attempt(() => api.post(csale, { v: 'NOKEY' }));
  check('offline: an entry without a save key is never kept', !(ob.readOutbox().some((e) => e.body?.v === 'NOKEY')));
  void k5;
  ob.keep({ key: 'theirs-1', method: 'POST', path: csale, body: { v: 'B1' }, label: 'Credit sale', siteId: null });
  ls.forecourt_auth_user = JSON.stringify({ staffId: 'S-B', name: 'Sup B' });
  ob.keep({ key: 'theirs-2', method: 'POST', path: csale, body: { v: 'B2' }, label: 'Credit sale', siteId: null });
  ls.forecourt_auth_user = JSON.stringify({ staffId: 'S-A', name: 'Sup A' });
  // send: the first goes, the reply to the second is lost, the third is refused
  sales.length = 0;
  script = ['ok', 'reply-lost'];
  let r1 = await m.exports.sendOutbox();
  check('offline: on reconnect the first is sent and leaves the device; a lost reply stops the round', r1.sent === 1 && r1.stoppedBy === 'no-connection' && sales.length === 2, JSON.stringify(r1));
  script = ['ok', 422, 'ok'];
  r1 = await m.exports.sendOutbox();
  const left = ob.readOutbox();
  check('offline: the entry whose reply was lost is sent again and recorded once', sales.filter((x) => x.litres === 10).length === 2 && sales.length === 3, `(server holds ${sales.length}: two sales of 10 L and the next entry)`);
  check('offline: a refused entry stays on the device with the server\'s reason', left.some((e) => e.state === 'refused' && e.refusal?.message === 'refused'), JSON.stringify(left.map((e) => [e.key.slice(0, 8), e.state])));
  check('offline: an entry made by someone else waits for them', left.some((e) => e.key === 'theirs-2' && e.state === 'waiting'));
  const ref = left.find((e) => e.state === 'refused');
  ob.discard(ref.key);
  check('offline: a refused entry goes only when someone discards it', !ob.readOutbox().some((e) => e.key === ref.key));
  // reads: the last good answer, when the connection drops
  script = ['ok'];
  await api.get('/api/shifts/current');
  let staleSeen = false; global.addEventListener(ob.STALE_EVENT, () => { staleSeen = true; });
  script = ['net'];
  const rd = await attempt(() => api.get('/api/shifts/current'));
  check('offline: a screen\'s read falls back to the last good answer and says so', rd.ok && staleSeen);
  script = ['net'];
  const rd2 = await attempt(() => api.get('/api/reports/anything'));
  check('offline: other reads are not kept', rd2.err?.code === 'NO_CONNECTION');
  m.exports.setSignedIn(false);
  script = ['net'];
  const rd3 = await attempt(() => api.get('/api/shifts/current'));
  check('offline: signing out forgets the saved reads', rd3.err?.code === 'NO_CONNECTION');
  global.fetch = realFetch;

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
