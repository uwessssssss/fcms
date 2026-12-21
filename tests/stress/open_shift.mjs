// Opens a shift at KIB01 through the API with every active nozzle manned; prints the shift id.
import { signIn } from './probe.mjs';
import { execFileSync } from 'node:child_process';
const sql = (q) => execFileSync('psql', ['-X','-At','-F','|','-c',q], { encoding: 'utf8' }).trim();
const sup = await signIn(process.env.WHO || 'SUP01');
const site = sup.siteId;
const today = sql(`SELECT fn_business_date('${site}', now())`);
const label = process.env.LABEL || sql(`SELECT l FROM unnest(ARRAY['DAY','NIGHT','MID']) l WHERE NOT EXISTS (SELECT 1 FROM shift WHERE site_id='${site}' AND business_date='${today}' AND label=l) LIMIT 1`);
const tanks = sql(`SELECT id, round(fn_book_stock(id),1) FROM tank WHERE site_id='${site}' AND is_active ORDER BY code`).split('\n').map(l=>l.split('|'));
const noz = sql(`SELECT id FROM nozzle WHERE site_id='${site}' AND is_active ORDER BY code`).split('\n');
const att = sql(`SELECT id FROM staff WHERE site_id='${site}' AND role='ATTENDANT' AND is_active ORDER BY employee_no`).split('\n');
const r = await sup.post('/api/shifts/open', { label, businessDate: today,
  openingDips: tanks.map(([id,b])=>({ tankId: id, productLitres: Number(b), waterLitres: 0 })),
  roster: noz.map((n,i)=>({ nozzleId: n, attendantId: att[i % att.length], volumeTotalizer: null, electronicTotalizer: null, photoUrl: null })) });
console.log(r);
