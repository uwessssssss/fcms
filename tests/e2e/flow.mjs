// =============================================================================
// A shift, through the real API, as the screens drive it (730).
//
// The database tests call the SQL directly; the browser tests never close a
// shift. This runs the C# in between: open with both meters carried, a
// handover checked on both meters, a preview that shows shortages instead of
// refusing them, closes the API must refuse, a close with a reason that goes
// to the manager flagged -- and where an appointed person is placed.
//
//   API=http://localhost:5000 PASSWORD=... PGDATABASE=fcms node flow.mjs
// Run LAST: it leaves a closed shift and new people in the demo.
// =============================================================================
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const API = (process.env.API || 'http://localhost:5000').replace(/\/$/, '');
const PASSWORD = process.env.PASSWORD || 'Demo-2026!';
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail: String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  flow: ${name}${detail ? ' -- ' + detail : ''}`);
};
const sql = (q) => execFileSync('psql', ['-d', process.env.PGDATABASE || 'fcms', '-X', '-At', '-F', '|', '-c', q],
  { encoding: 'utf8', env: { ...process.env, PGTZ: 'Africa/Kampala' } }).trim();
const near = (a, b, t = 0.011) => Math.abs(Number(a) - Number(b)) <= t;

let ip = 40;
async function signIn(employeeNo) {
  const xff = `10.40.0.${ip++}`;
  const r = await fetch(`${API}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': xff },
    body: JSON.stringify({ employeeNo, password: PASSWORD }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`${employeeNo} could not sign in: ${JSON.stringify(j)}`);
  const call = async (method, url, body, extra = {}) => {
    const res = await fetch(`${API}${url}`, {
      method, headers: { Authorization: 'Bearer ' + j.token, 'Content-Type': 'application/json', 'X-Forwarded-For': xff, ...extra },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let data = null; try { data = await res.json(); } catch { /* empty */ }
    return { status: res.status, data, code: data?.code };
  };
  return { ...j, get: (u) => call('GET', u), post: (u, b, h) => call('POST', u, b ?? {}, h), put: (u, b) => call('PUT', u, b ?? {}) };
}

const sup = await signIn('SUP01');
const site = sup.siteId;
const tanks = sql(`SELECT id FROM tank WHERE site_id = '${site}' AND is_active ORDER BY code`).split('\n');
const [nzA, nzB] = sql(`SELECT n.id FROM nozzle n JOIN tank t ON t.id = n.tank_id
                         WHERE n.site_id = '${site}' AND n.is_active ORDER BY n.code LIMIT 2`).split('\n');
const [att1, att2, att3] = sql(`SELECT id FROM staff WHERE site_id = '${site}' AND role = 'ATTENDANT' AND is_active
                                 ORDER BY employee_no LIMIT 3`).split('\n');
// What is in the ground: each tank's last closing dip, as a supervisor dips it.
// Not the book stock: after months of small losses the two differ, and dipping
// at book wiped that history out and showed it on the loss screen as a gain.
const lastDip = (t) => Number(sql(`SELECT round(product_litres, 1) FROM dip_reading WHERE tank_id = '${t}'
                                   AND context = 'SHIFT_CLOSE' ORDER BY captured_at DESC, id DESC LIMIT 1`));
const ground = Object.fromEntries(tanks.map((t) => [t, lastDip(t)]));
const lastClose = (nz) => sql(`SELECT volume_totalizer || '|' || electronic_totalizer FROM meter_reading
                                WHERE nozzle_id = '${nz}' AND NOT is_opening ORDER BY captured_at DESC, id DESC LIMIT 1`).split('|').map(Number);

// ---- open: no totals typed, both meters carried -------------------------------
const today = sql(`SELECT (now() AT TIME ZONE 'Africa/Kampala')::date`);
const [aManual, aElec] = lastClose(nzA);
const opened = await sup.post('/api/shifts/open', {
  label: 'MID', businessDate: today,
  openingDips: tanks.map((t) => ({ tankId: t, productLitres: ground[t], waterLitres: 0 })),
  roster: [
    { nozzleId: nzA, attendantId: att1, volumeTotalizer: null, electronicTotalizer: null, photoUrl: null },
    { nozzleId: nzB, attendantId: att2, volumeTotalizer: null, electronicTotalizer: null, photoUrl: null },
  ],
});
check('a supervisor opens a shift', opened.status === 200, `${opened.status} ${opened.code ?? ''} ${opened.data?.message ?? ''}`);
const shiftId = opened.data?.shiftId;
if (!shiftId) { fs.writeFileSync('out/FLOW.json', JSON.stringify(results, null, 2)); process.exit(1); }
const openA = sql(`SELECT volume_totalizer || '|' || electronic_totalizer FROM meter_reading mr
                    JOIN nozzle_assignment na ON na.id = mr.assignment_id
                   WHERE na.shift_id = '${shiftId}' AND na.nozzle_id = '${nzA}' AND mr.is_opening`).split('|').map(Number);
check('the opening carries both meters from the last close', near(openA[0], aManual, 0.001) && near(openA[1], aElec, 0.001),
  `manual ${openA[0]} (last close ${aManual}), electronic ${openA[1]} (last close ${aElec})`);

const detail = async () => (await sup.get(`/api/shifts/${shiftId}`)).data;
let d = await detail();
const asgA = d.assignments.find((a) => a.nozzleId === nzA);
check('the shift shows both opening meters', asgA && near(asgA.openingTotalizer, aManual, 0.001) && near(asgA.openingElectronic, aElec, 0.001),
  asgA ? `${asgA.openingTotalizer} / ${asgA.openingElectronic}` : 'no assignment');

// ---- handover: both meters, within 1 L ----------------------------------------
const hand = (extra) => sup.post('/api/forecourt/handover', {
  assignmentId: asgA.id, incomingAttendantId: att3, volumeTotalizer: aManual + 20, photoUrl: null, isRollover: false, ...extra });
let r = await hand({ electronicTotalizer: null });
check('a handover without the electronic meter is refused', r.status === 422 && r.code === 'ELECTRONIC_READING_REQUIRED', `${r.status} ${r.code}`);
r = await hand({ electronicTotalizer: aElec + 22 });
check('a handover with the meters 2 L apart is refused', r.status === 422 && r.code === 'METER_PAIR_DISAGREES', `${r.status} ${r.code}`);
r = await hand({ electronicTotalizer: aElec + 20.4 });
check('a handover with the meters 0.4 L apart goes through', r.status === 200, `${r.status} ${r.code ?? ''} ${r.data?.message ?? ''}`);
d = await detail();
const asgA2 = d.assignments.find((a) => a.nozzleId === nzA && a.state === 'ACTIVE');
const asgB = d.assignments.find((a) => a.nozzleId === nzB && a.state === 'ACTIVE');
check('the incoming attendant opens on both handover readings', asgA2 && near(asgA2.openingTotalizer, aManual + 20, 0.001) && near(asgA2.openingElectronic, aElec + 20.4, 0.001),
  asgA2 ? `${asgA2.openingTotalizer} / ${asgA2.openingElectronic}` : 'none');

// ---- the close: preview, refusals, then a reasoned close ----------------------
// Twenty litres more on each nozzle; nozzle B's electronic head off by `apartB`.
const body = (apartB, reasonB, shortReason) => ({
  reason: 'SCHEDULED',
  readings: [
    { assignmentId: asgA2.id, volumeTotalizer: asgA2.openingTotalizer + 20, electronicTotalizer: asgA2.openingElectronic + 20.2,
      amountTotalizer: null, isRollover: false, photoUrl: null, evidenceReason: null, capturedAt: null, differenceReason: null },
    { assignmentId: asgB.id, volumeTotalizer: asgB.openingTotalizer + 20, electronicTotalizer: asgB.openingElectronic + 20 + apartB,
      amountTotalizer: null, isRollover: false, photoUrl: null, evidenceReason: null, capturedAt: null, differenceReason: reasonB },
  ],
  dips: tanks.map((t) => {
    const out = [nzA, nzB].filter((n) => sql(`SELECT tank_id FROM nozzle WHERE id = '${n}'`) === t).length * 20;
    const extra = sql(`SELECT tank_id FROM nozzle WHERE id = '${nzA}'`) === t ? 20 : 0;   // the first holder's 20 L
    return { tankId: t, productLitres: Math.round((ground[t] - out - extra) * 10) / 10, waterLitres: 0, dipMm: null, waterDipMm: null, temperatureC: null, photoUrl: null, capturedAt: null };
  }),
  cashUps: [att1, att2, att3].map((a) => ({ attendantId: a, cash: 0, tenders: [], shortageReason: shortReason, notes: null })),
});

r = await sup.post(`/api/shifts/${shiftId}/close-preview`, body(0, null, null));
check('the preview runs with nobody\'s shortage explained', r.status === 200, `${r.status} ${r.code ?? ''} ${r.data?.message ?? ''}`);
const cus = r.data?.cashUps ?? [];
check('the preview shows each attendant short, not balanced', cus.length === 3 && cus.every((c) => !c.isBalanced && c.shortageRaised > 0 && c.unallocated > 0),
  cus.map((c) => `${c.fullName}: short ${c.shortageRaised}, balanced ${c.isBalanced}`).join('; '));
check('each preview statement adds up, meters to cash', cus.length > 0 && cus.every((c) =>
  near(c.meteredLitres - c.testLitres - c.ownUseLitres - c.returnedLitres, c.soldLitres, 0.001)
  && near(c.fuelValue + c.shopValue - c.mobileMoney - c.cardAndVouchers - c.creditTotal - c.agreedPrices - c.discountTotal - c.cashDropped, c.expectedCash)
  && near(c.expectedCash - c.cashAtClose, c.shortageRaised - c.overageRaised)),
  cus.map((c) => `${c.fullName}: ${c.soldLitres} L, expects ${c.expectedCash}`).join('; '));
check('the preview left nothing behind', sql(`SELECT state FROM shift WHERE id = '${shiftId}'`) === 'OPEN');

// ---- (1320) the last transaction on each terminal and till ------------------
// Optional, recorded while the shift is open, fixed once it is closed.
const momoCh = sql(`SELECT id FROM payment_channel WHERE site_id = '${site}' AND kind = 'MOBILE_MONEY' AND is_active ORDER BY code LIMIT 1`);
{
  const list = await sup.get(`/api/shifts/${shiftId}/channel-cutoffs`);
  const active = sql(`SELECT count(*) FROM payment_channel WHERE site_id = '${site}' AND is_active`);
  check('cut-off: the open shift lists every terminal and till of the station', list.status === 200 && String(list.data?.length) === active,
    `${list.status} ${list.data?.length} of ${active}`);
  const noAmount = await sup.put(`/api/shifts/${shiftId}/channel-cutoffs/${momoCh}`, { lastTxnRef: 'FLOW-MP-1', lastTxnAmount: null });
  check('cut-off: an ID without its amount is refused', noAmount.status === 422 && noAmount.code === 'CUTOFF_AMOUNT', `${noAmount.status} ${noAmount.code}`);
  const put = await sup.put(`/api/shifts/${shiftId}/channel-cutoffs/${momoCh}`, { lastTxnRef: ' FLOW-MP-1 ', lastTxnAmount: 12500 });
  check('cut-off: the supervisor records the till\'s last transaction',
    put.status === 204 && sql(`SELECT last_txn_ref || '|' || last_txn_amount FROM shift_channel_cutoff WHERE shift_id = '${shiftId}' AND channel_id = '${momoCh}'`) === 'FLOW-MP-1|12500.00',
    `${put.status} ${put.code ?? ''}`);
}

r = await sup.post(`/api/shifts/${shiftId}/close`, body(0, null, null));
check('a close with shortages unexplained is refused', r.status === 422 && r.code === 'SHORTAGE_NEEDS_REASON', `${r.status} ${r.code}`);
r = await sup.post(`/api/shifts/${shiftId}/close`, body(3, null, 'Flow test: nothing handed in'));
check('a close with the meters 3 L apart and no reason is refused', r.status === 422 && r.code === 'METER_PAIR_DISAGREES', `${r.status} ${r.code}`);
r = await sup.post(`/api/shifts/${shiftId}/close`, body(3, 'Electronic head sticking, technician called', 'Flow test: nothing handed in'));
check('with the reasons given, it closes', r.status === 200, `${r.status} ${r.code ?? ''} ${r.data?.message ?? ''}`);
{
  const late = await sup.put(`/api/shifts/${shiftId}/channel-cutoffs/${momoCh}`, { lastTxnRef: 'FLOW-MP-2', lastTxnAmount: 100 });
  const after = await sup.get(`/api/shifts/${shiftId}/channel-cutoffs`);
  check('cut-off: once the shift is closed it is fixed, and still shown',
    late.status === 422 && late.code === 'SHIFT_CLOSED' && (after.data ?? []).some((x) => x.channelId === momoCh && x.lastTxnRef === 'FLOW-MP-1'),
    `${late.status} ${late.code}`);
}
// The dips fell by what the meters let out, so the loss screen shows this
// shift's own few litres -- not the tank's history since the demo began.
const dayLoss = sql(`SELECT string_agg(tank_code || ' ' || round(loss_litres, 1), ', ' ORDER BY tank_code)
                       FROM fn_daily_stock_loss('${today}', '${today}') WHERE site_id = '${site}'`);
check('the loss screen shows this shift\'s litres, not months of history',
  !!dayLoss && dayLoss.split(', ').every((x) => Math.abs(Number(x.split(' ').pop())) < 25), dayLoss);
const flag = sql(`SELECT level || '|' || (detail->>'divergence') || '|' || (detail->>'reason') FROM exception_flag
                   WHERE shift_id = '${shiftId}' AND code = 'METER_DIVERGENCE'`).split('|');
check('the 3 L goes to the manager, CRITICAL, with its reason', flag[0] === 'CRITICAL' && near(flag[1], 3, 0.001) && flag[2]?.startsWith('Electronic head'), flag.join(' / '));
check('each shortage carries its reason',
  sql(`SELECT count(*) FROM staff_shortage WHERE shift_id = '${shiftId}' AND reason = 'Flow test: nothing handed in'`) === '3');

// ---- a price change while a shift is open ---------------------------------------
// The Close shift screen's price-change button, through the API, shaped as the
// screen sends it: dips in litres, the same people reopening where they closed.
// It had never completed: the database refused the change half-executed, and
// the reopen looked for dips in millimetres (audit, 15 Dec 2026; 1060).
{
  const dipNow = (t) => Number(sql(`SELECT round(product_litres, 1) FROM dip_reading WHERE tank_id = '${t}'
                                    AND context = 'SHIFT_CLOSE' ORDER BY captured_at DESC, id DESC LIMIT 1`));
  const g2 = Object.fromEntries(tanks.map((t) => [t, dipNow(t)]));
  // A label not yet run today: one of each runs per business day, and the
  // suites before this one may have used any of them (CI, 16 Dec 2026).
  const freeLabel = sql(`SELECT l FROM unnest(ARRAY['DAY','MID','NIGHT']) AS l
                          WHERE NOT EXISTS (SELECT 1 FROM shift WHERE site_id = '${site}'
                                             AND business_date = '${today}' AND label = l)
                          LIMIT 1`);
  const o2 = await sup.post('/api/shifts/open', {
    label: freeLabel || 'NIGHT', businessDate: today,
    openingDips: tanks.map((t) => ({ tankId: t, productLitres: g2[t], waterLitres: 0 })),
    roster: [
      { nozzleId: nzA, attendantId: att1, volumeTotalizer: null, electronicTotalizer: null, photoUrl: null },
      { nozzleId: nzB, attendantId: att2, volumeTotalizer: null, electronicTotalizer: null, photoUrl: null },
    ],
  });
  check('price break: a second shift opens', o2.status === 200, `${o2.status} ${o2.code ?? ''} ${o2.data?.message ?? ''}`);
  const s2 = o2.data?.shiftId;
  const mgr = await signIn('MGR01');
  const prodA = sql(`SELECT t.product_id FROM nozzle n JOIN tank t ON t.id = n.tank_id WHERE n.id = '${nzA}'`);
  const oldPrice = Number(sql(`SELECT unit_price FROM shift_price WHERE shift_id = '${s2}' AND product_id = '${prodA}'`));
  const newPrice = oldPrice + 60;
  const pc = sql(`INSERT INTO price_change (tenant_id, site_id, product_id, old_price, new_price, effective_from, source,
                                           directive_ref, status, authorised_by)
                  SELECT tenant_id, id, '${prodA}', ${oldPrice}, ${newPrice}, now(), 'OMC_DIRECTIVE', 'Flow test notice',
                         'PENDING', '${mgr.staffId}' FROM site WHERE id = '${site}' RETURNING id`).split('\n')[0];
  const d2 = (await sup.get(`/api/shifts/${s2}`)).data;
  const asg = d2.assignments.filter((a) => a.state === 'ACTIVE');
  const tenOn = (t) => asg.filter((a) => sql(`SELECT tank_id FROM nozzle WHERE id = '${a.nozzleId}'`) === t).length * 10;
  const req = {
    readings: asg.map((a) => ({ assignmentId: a.id, volumeTotalizer: a.openingTotalizer + 10, electronicTotalizer: a.openingElectronic + 10,
      amountTotalizer: null, isRollover: false, photoUrl: null, evidenceReason: null, capturedAt: null, differenceReason: null })),
    dips: tanks.map((t) => ({ tankId: t, productLitres: Math.round((g2[t] - tenOn(t)) * 10) / 10, waterLitres: 0,
      dipMm: null, waterDipMm: null, temperatureC: null, photoUrl: null, capturedAt: null })),
    cashUps: [att1, att2].map((a) => ({ attendantId: a, cash: 0, tenders: [], shortageReason: 'Flow test: price break', notes: null })),
    nextRoster: asg.map((a) => ({ nozzleId: a.nozzleId, attendantId: a.attendantId,
      volumeTotalizer: a.openingTotalizer + 10, electronicTotalizer: a.openingElectronic + 10, photoUrl: null })),
  };
  r = await mgr.post(`/api/ops/prices/${pc}/execute`, req, { 'Idempotency-Key': `break-${pc}-${s2}` });
  check('price break: the change executes with the shift open', r.status === 200, `${r.status} ${r.code ?? ''} ${r.data?.message ?? ''}`);
  const next = r.data?.nextShiftId;
  check('price break: the answer names the shift closed and the one opened', r.data?.closedShiftId === s2 && !!next && next !== s2,
    JSON.stringify(r.data));
  if (next) {
    check('price break: the old shift closed for the price change, at the old price',
      sql(`SELECT state || '|' || closed_reason FROM shift WHERE id = '${s2}'`).endsWith('|PRICE_CHANGE')
      && near(sql(`SELECT unit_price FROM shift_price WHERE shift_id = '${s2}' AND product_id = '${prodA}'`), oldPrice),
      sql(`SELECT state || ' ' || closed_reason FROM shift WHERE id = '${s2}'`));
    check('price break: the new shift is open at the new price',
      sql(`SELECT state FROM shift WHERE id = '${next}'`) === 'OPEN'
      && near(sql(`SELECT unit_price FROM shift_price WHERE shift_id = '${next}' AND product_id = '${prodA}'`), newPrice),
      `${sql(`SELECT unit_price FROM shift_price WHERE shift_id = '${next}' AND product_id = '${prodA}'`)} vs ${newPrice}`);
    check('price break: each nozzle opens where it closed',
      sql(`SELECT count(*) FROM meter_reading c JOIN nozzle_assignment na ON na.id = c.assignment_id AND na.shift_id = '${s2}'
            WHERE NOT c.is_opening AND NOT EXISTS (SELECT 1 FROM meter_reading o WHERE o.shift_id = '${next}' AND o.is_opening
              AND o.nozzle_id = c.nozzle_id AND o.volume_totalizer = c.volume_totalizer)`) === '0');
    check('price break: the change is executed, naming both shifts',
      sql(`SELECT status || '|' || shift_closed_id || '|' || shift_opened_id FROM price_change WHERE id = '${pc}'`) === `EXECUTED|${s2}|${next}`);
    // Close the reopened shift with nothing sold, so the demo is left with no shift open.
    const d3 = (await sup.get(`/api/shifts/${next}`)).data;
    const a3 = d3.assignments.filter((a) => a.state === 'ACTIVE');
    r = await sup.post(`/api/shifts/${next}/close`, {
      reason: 'SCHEDULED',
      readings: a3.map((a) => ({ assignmentId: a.id, volumeTotalizer: a.openingTotalizer, electronicTotalizer: a.openingElectronic,
        amountTotalizer: null, isRollover: false, photoUrl: null, evidenceReason: null, capturedAt: null, differenceReason: null })),
      dips: req.dips,
      cashUps: [att1, att2].map((a) => ({ attendantId: a, cash: 0, tenders: [], shortageReason: null, notes: null })),
    });
    check('price break: the reopened shift closes in turn', r.status === 200, `${r.status} ${r.code ?? ''} ${r.data?.message ?? ''}`);
  }
}

// ---- a pump's nozzle count: 1, 2 or 4, anything else asked -------------------
// Most pumps have 1, 2 or 4 nozzles; another count is usually a nozzle put on
// the wrong pump. The server asks (NOZZLE_COUNT_UNUSUAL) until confirmed: a
// 4-nozzle pump has 3 while it is set up, so it cannot be forbidden.
{
  const ho = await signIn('HO01');
  const nz = Date.now() % 100000;   // its own: n is declared further down
  const at = { 'X-Site-Id': site };
  const tank = sql(`SELECT id FROM tank WHERE site_id = '${site}' AND is_active ORDER BY code LIMIT 1`);
  const pr = await ho.post('/api/admin/pumps', { code: `PX${nz}`, make: null, serialNo: null }, at);
  check('nozzle count: head office adds a pump', pr.status === 200, `${pr.status} ${pr.data?.message ?? ''}`);
  const pump = pr.data?.pumpId;
  const add = (no, confirm) => ho.post('/api/admin/nozzles',
    { code: `PX${nz}-N${no}${confirm ? 'C' : ''}`, pumpId: pump, tankId: tank, integerDigits: 6, maxFlowLpm: 50, confirmNozzleCount: confirm }, at);
  const n1 = await add(1, false), n2 = await add(2, false);
  check('nozzle count: a first and second nozzle go on without a question', n1.status === 200 && n2.status === 200, `${n1.status} ${n2.status}`);
  const n3 = await add(3, false);
  check('nozzle count: a third is asked about, and nothing is added', n3.status === 409 && n3.code === 'NOZZLE_COUNT_UNUSUAL'
    && /Are you sure/.test(n3.data?.message ?? '') && sql(`SELECT count(*) FROM nozzle WHERE pump_id = '${pump}'`) === '2',
    `${n3.status} ${n3.code} ${n3.data?.message ?? ''}`);
  const n3c = await add(3, true);
  const n4 = await add(4, false);
  check('nozzle count: confirmed, the third goes on; the fourth needs no question', n3c.status === 200 && n4.status === 200
    && sql(`SELECT count(*) FROM nozzle WHERE pump_id = '${pump}' AND is_active`) === '4', `${n3c.status} ${n4.status}`);
  // Take the test pump out of service again: no shift ever used it.
  for (const id of sql(`SELECT id FROM nozzle WHERE pump_id = '${pump}'`).split('\n').filter(Boolean)) {
    await ho.post(`/api/admin/equipment/nozzle/${id}/active?active=false`, {}, at);
  }
  await ho.post(`/api/admin/equipment/pump/${pump}/active?active=false`, {}, at);
}

// ---- appointments: where a person is placed -----------------------------------
const ho = await signIn('HO01'); const mgr = await signIn('MGR01'); const adm = await signIn('SYSADMIN');
const depot = sql(`SELECT id FROM site WHERE kind = 'DEPOT' LIMIT 1`);
const headOffice = sql(`SELECT head_office_id FROM tenant LIMIT 1`);
const n = Date.now() % 100000;
const person = (who, role, siteId, no) => who.post('/api/v1/organisation/people',
  { siteId, employeeNo: `FLW${no}${n}`, fullName: `Flow ${role} ${no}`, role, phone: null, hiredOn: null });
const placed = (no) => sql(`SELECT site_id FROM staff WHERE employee_no = 'FLW${no}${n}'`);
r = await person(ho, 'ATTENDANT', null, 1);
check('head office must say which station', r.status === 422 && r.code === 'SITE_REQUIRED', `${r.status} ${r.code}`);
r = await person(ho, 'ATTENDANT', site, 2);
check('head office appoints to the station it names', r.status === 200 && placed(2) === site, `${r.status} ${r.code ?? ''}`);
r = await person(ho, 'AUDITOR', site, 3);
check('an auditor belongs to the head office, whatever is sent', r.status === 200 && placed(3) === headOffice, `${r.status} ${r.code ?? ''}`);
r = await person(mgr, 'ATTENDANT', depot, 4);
check('a station manager cannot appoint at another site', r.status === 403 && r.code === 'OWN_SITE_ONLY', `${r.status} ${r.code}`);
r = await person(mgr, 'ATTENDANT', null, 5);
check('a station manager appoints to their own station', r.status === 200 && placed(5) === site, `${r.status} ${r.code ?? ''}`);
r = await person(ho, 'HEAD_OFFICE', null, 6);
check('head office cannot appoint head office', r.status === 403, `${r.status} ${r.code}`);
r = await person(adm, 'HEAD_OFFICE', null, 7);
check('a system administrator appoints head office, at the head office', r.status === 200 && placed(7) === headOffice, `${r.status} ${r.code ?? ''}`);
r = await person(adm, 'DIRECTOR', site, 8);
check('nobody can appoint a director', r.status === 422 && r.code === 'NO_DIRECTOR', `${r.status} ${r.code}`);

// ---- each site sees only itself ----------------------------------------------
const dep = await signIn('DEP01');
const anyShift = sql(`SELECT s.id FROM shift s JOIN site si ON si.id = s.site_id WHERE si.kind = 'STATION' ORDER BY s.opened_at DESC LIMIT 1`);
r = await dep.get(`/api/shifts/${anyShift}/activity`);
check('a depot manager cannot read a station shift', r.status === 403, `${r.status} ${r.code ?? ''}`);
const year = new Date().getFullYear();
r = await dep.get(`/api/reports/directors?from=${year - 1}-01-01&to=${year}-12-31`);
const depName = sql(`SELECT name FROM site WHERE id = '${depot}'`);
check('the depot manager\'s pack holds only the depot', r.status === 200
  && (r.data.sites ?? []).every((x) => x.siteName === depName)
  && !(r.data.awaiting ?? []).some((x) => x.kind === 'Shortage' && x.description.includes('Nabirye')),
  `${r.status} ${(r.data?.sites ?? []).map((x) => x.siteName).join(', ')}`);
r = await ho.get(`/api/reports/directors?from=${year - 1}-01-01&to=${year}-12-31`);
check('head office\'s pack holds every site', r.status === 200 && (r.data.sites ?? []).length >= 2, `${(r.data?.sites ?? []).length} sites`);

// ---- a company anywhere in East Africa ------------------------------------------
// Kenya: blank currency and clock take the country's own; a new site keeps the
// company's clock, not Kampala's; a currency FCMS does not keep books in is refused.
const stamp = Date.now().toString(36).slice(-5).toUpperCase();
r = await adm.post('/api/v1/organisation/companies', {
  name: `Nakuru Fuels ${stamp}`, legalName: null, registrationNo: null, taxId: null,
  countryCode: 'KE', baseCurrency: '', timezone: '',
  headOfficeName: 'Nakuru head office', headOfficeAddress: null,
  headOfficeEmployeeNo: `NK${stamp}`, headOfficeManagerName: 'Wanjiru Kamau', headOfficePhone: null,
});
const ke = r.data;
check('a Kenyan company keeps its books in Kenya shillings, on Nairobi time',
  r.status === 200 && ke?.baseCurrency === 'KES' && ke?.timezone === 'Africa/Nairobi',
  `${r.status} ${ke?.baseCurrency} ${ke?.timezone} ${r.code ?? ''}`);
if (ke?.id) {
  r = await adm.post('/api/v1/organisation/sites', { companyId: ke.id, code: `NK${stamp}`, name: 'Nakuru Town',
    kind: 'STATION', address: null, timezone: '', dayStartsAt: '06:00:00', revenueTarget: null });
  const tz = r.status === 200 ? sql(`SELECT timezone FROM site WHERE code = 'NK${stamp}'`) : '';
  check('its new station keeps the company\'s clock', tz === 'Africa/Nairobi', `${r.status} ${tz} ${r.code ?? ''}`);
}
r = await adm.post('/api/v1/organisation/companies', {
  name: `Bad Currency ${stamp}`, countryCode: 'UG', baseCurrency: 'XYZ', timezone: '',
  headOfficeName: 'HO', headOfficeEmployeeNo: `BC${stamp}`, headOfficeManagerName: 'Test Person',
});
check('a currency FCMS does not keep books in is refused', r.status === 422 && r.code === 'CURRENCY_NOT_SUPPORTED', `${r.status} ${r.code ?? ''}`);

// The Kenyan company was only for this test. Switched off, the server holds
// one company again: since 1020, a second active one makes the sign-in screen
// ask every later script for a company code (as it should for real clients).
if (ke?.id) sql(`UPDATE tenant SET is_active = false WHERE id = '${ke.id}'`);

// ── Audit of 16 Dec 2026: who sees and changes what ───────────────────────
{
  const ho = await signIn('HO01');
  const supSite = sql(`SELECT name FROM site WHERE id = '${site}'`);
  const supStaff = await sup.get('/api/admin/staff');
  const hoStaff = await ho.get('/api/admin/staff');
  const supSites = [...new Set((supStaff.data ?? []).map((x) => x.siteName))];
  check('item 15: a supervisor sees only their own station\'s people; head office sees the company',
    supStaff.status === 200 && supSites.length === 1 && supSites[0] === supSite
      && new Set((hoStaff.data ?? []).map((x) => x.siteName)).size > 1,
    `${supStaff.status} sup sees ${supSites.join(', ')}; ho sees ${new Set((hoStaff.data ?? []).map((x) => x.siteName)).size} sites`);

  const from = sql(`SELECT (current_date - 30)::text`), to = sql(`SELECT current_date::text`);
  const hoLoads = await ho.get(`/api/depot/bulk-sales?from=${from}&to=${to}`);
  const dsup = await signIn('DSUP01');
  const supLoads = await dsup.get(`/api/depot/bulk-sales?from=${from}&to=${to}`);
  check('item 5: the depot supervisor gets the loads without their cost; head office gets the cost',
    supLoads.status === 200 && (supLoads.data ?? []).length > 0 && supLoads.data.every((l) => l.unitCost === null)
      && (hoLoads.data ?? []).some((l) => l.unitCost !== null),
    `${supLoads.status} ${(supLoads.data ?? []).length} loads, costs shown ${(supLoads.data ?? []).filter((l) => l.unitCost !== null).length}; ho ${(hoLoads.data ?? []).filter((l) => l.unitCost !== null).length}`);

  const mgr = await signIn('MGR01');
  const other = sql(`SELECT id || '|' || employee_no || '|' || full_name FROM staff
                      WHERE role = 'MANAGER' AND employee_no <> 'MGR01' AND is_active
                        AND site_id = (SELECT site_id FROM staff WHERE employee_no = 'MGR01' ORDER BY created_at LIMIT 1)
                      ORDER BY employee_no LIMIT 1`).split('|');
  const r2 = await mgr.put(`/api/admin/staff/${other[0]}`, { employeeNo: other[1] + 'X', fullName: other[2], role: 'MANAGER', phone: null, hiredOn: null });
  const still = sql(`SELECT employee_no FROM staff WHERE id = '${other[0]}'`);
  check('item 2: a manager cannot renumber the other manager (their sign-in code)',
    r2.status === 422 && r2.code === 'MAY_NOT_CHANGE_IDENTITY' && still === other[1], `${r2.status} ${r2.code ?? ''} now ${still}`);
  // (1190) A manager at another site is not theirs to change at all.
  const away = sql(`SELECT id || '|' || employee_no || '|' || full_name FROM staff
                     WHERE role = 'MANAGER' AND is_active AND site_id <> (SELECT site_id FROM staff WHERE employee_no = 'MGR01' ORDER BY created_at LIMIT 1)
                       AND tenant_id = (SELECT tenant_id FROM staff WHERE employee_no = 'MGR01' ORDER BY created_at LIMIT 1)
                     ORDER BY employee_no LIMIT 1`).split('|');
  if (away[0]) {
    const r3 = await mgr.put(`/api/admin/staff/${away[0]}`, { employeeNo: away[1] + 'X', fullName: away[2], role: 'MANAGER', phone: null, hiredOn: null });
    const still3 = sql(`SELECT employee_no FROM staff WHERE id = '${away[0]}'`);
    check('item 2: a station manager cannot change a manager at another site', r3.status === 403 && r3.code === 'OTHER_STATION' && still3 === away[1], `${r3.status} ${r3.code ?? ''} now ${still3}`);
  }
  const r404 = await ho.put('/api/admin/staff/00000000-0000-4000-8000-00000000dead', { employeeNo: 'NOONE', fullName: 'No One', role: 'SUPERVISOR', phone: null, hiredOn: null });
  check('item 2: changing someone who does not exist is a 404, not a quiet success', r404.status === 404, `${r404.status} ${r404.code ?? ''}`);

  // Item 11: five calls answered "done" for an id that does not exist.
  const nobody = '00000000-0000-4000-8000-00000000dead';
  const dipsBefore = sql(`SELECT count(*) FROM dip_reading WHERE context = 'STOCK_TAKE'`);
  const got = {
    unlock: (await ho.post(`/api/admin/staff/${nobody}/unlock`)).status,
    revoke: (await ho.post(`/api/admin/staff/${nobody}/revoke-access`)).status,
    tank: (await sup.post(`/api/ops/stock-counts/${nobody}/tanks`, { tankId: tanks[0], productLitres: 1000, varianceReason: null })).status,
    dry: (await sup.post(`/api/dry-counts/${nobody}/items`, { itemId: nobody, countedQty: 1, varianceReason: null })).status,
    customer: (await mgr.put(`/api/credit/customers/${nobody}`, { code: 'NOONE', name: 'No one', contactPhone: null, creditLimit: 0, paymentTermsDays: 30 })).status,
  };
  const dipsAfter = sql(`SELECT count(*) FROM dip_reading WHERE context = 'STOCK_TAKE'`);
  check('item 11: unlock, revoke access, count a tank, count an item and change a customer are 404 for an id that does not exist',
    Object.values(got).every((x) => x === 404) && dipsAfter === dipsBefore,
    `${JSON.stringify(got)}; stock-take dips ${dipsBefore} -> ${dipsAfter}`);

  // Item 10: a body missing a required field is a 400 that names it -- it
  // reached a .Trim() on null and came back a 500.
  const noCode = await mgr.post('/api/credit/customers', { name: 'Field test', contactPhone: null, creditLimit: 0, paymentTermsDays: 30 });
  const noNumber = await ho.put(`/api/admin/staff/${other[0]}`, { fullName: other[2], role: 'MANAGER' });
  check('item 10: a missing field is refused with 400 naming it, not a server error',
    noCode.status === 400 && noCode.code === 'MISSING_FIELD' && /'code'/.test(noCode.data?.message ?? '')
      && noNumber.status === 400 && /'employeeNo'/.test(noNumber.data?.message ?? ''),
    `${noCode.status} ${noCode.data?.message ?? ''} / ${noNumber.status} ${noNumber.data?.message ?? ''}`);

  // Item 8: a month whose controls differ at its end does not close on a
  // click. Found through the API (company-scoped), never closed by this test.
  let target = null;
  for (let back = 1; back <= 6 && !target; back++) {
    const ym = sql(`SELECT to_char(date_trunc('month', current_date) - interval '${back} month', 'YYYY-MM')`);
    const end = sql(`SELECT (date_trunc('month', current_date) - interval '${back - 1} month' - interval '1 day')::date`);
    const open = sql(`SELECT count(*) FROM gl_period WHERE period_start = '${ym}-01' AND closed_at IS NOT NULL`) === '0';
    const ctl = await ho.get(`/api/books/controls?asOf=${end}`);
    if (open && (ctl.data ?? []).some((c) => c.ok === false)) target = ym;
  }
  if (!target) {
    check('item 8: a recent open month with a control that differs exists in the demo', false, 'none in the last 6 months');
  } else {
    const [y, m] = target.split('-').map(Number);
    const acc = await signIn('ACC01');
    const byAcc = await acc.post(`/api/books/periods/${y}/${m}/close`, { reason: null });
    const byHo = await ho.post(`/api/books/periods/${y}/${m}/close`, { reason: null });
    const shortWhy = await ho.post(`/api/books/periods/${y}/${m}/close`, { reason: 'ok' });
    const stillOpen = sql(`SELECT count(*) FROM gl_period WHERE period_start = '${target}-01' AND closed_at IS NOT NULL`) === '0';
    check(`item 8: ${target} has a control that differs -- the accountant cannot close it, head office only with a written reason`,
      byAcc.status === 422 && byAcc.code === 'CONTROLS_DIFFER' && byHo.status === 422 && byHo.code === 'CLOSE_REASON_REQUIRED'
        && shortWhy.code === 'CLOSE_REASON_REQUIRED' && stillOpen,
      `acc ${byAcc.status} ${byAcc.code}; ho ${byHo.status} ${byHo.code}; "ok" ${shortWhy.code}; still open ${stillOpen}`);
  }
}

fs.mkdirSync('out', { recursive: true });
fs.writeFileSync('out/FLOW.json', JSON.stringify(results, null, 2));
const failed = results.filter((x) => !x.ok).length;
console.log(`\n${results.length - failed}/${results.length} flow checks pass`);
process.exit(failed ? 1 : 0);
