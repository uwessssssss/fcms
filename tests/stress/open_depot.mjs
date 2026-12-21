import { signIn } from './probe.mjs';
import { execFileSync } from 'node:child_process';
const sql = (q) => execFileSync('psql', ['-X','-At','-F','|','-c',q], { encoding: 'utf8' }).trim();
const dep = await signIn('DEP01'); const site='0b000000-0000-4000-8000-000000000002';
const tanks = sql(`SELECT id, round(fn_book_stock(id),1) FROM tank WHERE site_id='${site}' AND is_active ORDER BY code`).split('\n').map(l=>l.split('|'));
console.log(await dep.post('/api/depot/day/open', { siteId: site, label: process.env.LABEL || 'DAY', dips: tanks.map(([id,b])=>({tankId:id, productLitres:Number(b), waterLitres:0})) }));
