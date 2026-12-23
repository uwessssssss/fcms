// Two (or N) bulk loads at once that the tank cannot both fill.
import { signIn } from './probe.mjs';
import { execFileSync } from 'node:child_process';
const sql = (q) => execFileSync('psql', ['-X','-At','-c',q], { encoding: 'utf8' }).trim();
const N = Number(process.env.N || 2);
const dep = await signIn('DEP01');
const site = '0b000000-0000-4000-8000-000000000002'; console.log('login siteId', dep.siteId);
const tanks = sql(`select id||'|'||code||'|'||round(fn_book_stock(id),1)||'|'||round(fn_book_stock(id) - dead_stock,1) from tank where site_id='${site}' and is_active order by code`).split('\n').map(l=>{const [id,code,b,s]=l.split('|');return {id,code,b:Number(b),sellable:Number(s)}});
let cur = await dep.get(`/api/depot/day/current?site=${site}`); console.log('current day', cur.slice(0,120));
if (!/"id"/.test(cur) || /null/.test(cur.slice(4,10))) {
  console.log('open day', await dep.post('/api/depot/day/open', { siteId: site, label: 'DAY', dips: tanks.map(t=>({tankId:t.id, productLitres:t.b, waterLitres:0})) }));
}
// The tank with the most fuel above its dead stock: what a load may take.
const t = [...tanks].sort((x, y) => y.sellable - x.sellable)[0];
const custs = sql(`select id from credit_customer where site_id='${site}' and is_active order by code`).split('\n'); const cust = custs[0];
const price = Number(sql(`select coalesce((select unit_price from bulk_sale where tank_id='${t.id}' order by id desc limit 1), 5000)`));
const stock = Number(sql(`select round(fn_book_stock('${t.id}'),1)`));
// 60% of what can be SOLD: any one load fits, no two do. Sized on the book
// figure, every load was refused on its own and the race never ran.
const each = Math.floor(t.sellable * 0.6);
const before = Number(sql(`select count(*) from bulk_sale where tank_id='${t.id}'`));
console.log(`tank ${t.code} stock ${stock} L, ${t.sellable} L above dead stock; ${N} loads of ${each} L at once`);
const tag = Date.now();
const res = await Promise.all([...Array(N)].map((_, i) => dep.post('/api/depot/bulk-sales', { tankId: t.id, customerId: custs[i % custs.length], invoiceNo: `RACE-${tag}-${i}`, truckReg: `UBX ${i}`, driverName: 'Race', destination: 'Test', meteredLitres: each, dippedLitres: null, basis: 'METER', unitPrice: price, paymentTerms: process.env.TERMS || 'CASH', sealNumbers: [] })));
await new Promise(r=>setTimeout(r,1500));
const saved = sql(`select string_agg(invoice_no, ',') from bulk_sale where invoice_no like 'RACE-${tag}-%'`);
res.forEach((r,i)=>console.log(`load ${i}: ${r.slice(0,160)}`));
console.log(`answers 200: ${res.filter(r=>r.startsWith('200')).length}; rows saved: ${saved ? saved.split(',').length : 0} (${saved}); tank now ${sql(`select round(fn_book_stock('${t.id}'),1)`)} L`);
