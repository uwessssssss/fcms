'use client';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { api, ApiError } from '@/lib/api';
import { cur, money } from '@/lib/currency';
import { businessToday, daysBefore } from '@/lib/dates';
import { useCan } from '@/lib/useCan';
import { useSort } from '@/lib/useSort';
import { usePaged } from '@/lib/usePaged';
import { rowOpen } from '@/lib/rowOpen';
import { useQueryParam } from '@/lib/useQueryParam';
import { useToast } from '@/components/ui/Toast';
import { FormProblem } from '@/components/ui/Issues';
import DetailDrawer from '@/components/ui/DetailDrawer';
import Term from '@/components/ui/Term';
import type { OpeningAccount, OpeningOverview } from '@/types/api';
import { dateTime } from '@/lib/format';

/**
 * What the company had on the day before it started in FCMS.
 *
 * Four kinds of figure, one tab each: fuel in each tank, goods on each shelf,
 * what each customer owed, what was owed to each supplier. Each is typed in
 * once from the old system's closing report and goes into the books against
 * the owner's equity (3000).
 *
 * The rules are the database's and its messages are shown as they come:
 * stock at a cost above zero, only on a tank or item with no history yet;
 * one opening per account, dated before the account's first entry. A wrong
 * account figure is voided with a reason and recorded again; it is never
 * edited. Stock with history is corrected with a stock count.
 */
type Tab = 'fuel' | 'shop' | 'customers' | 'suppliers';
const TABS: [Tab, string][] = [['fuel', 'Fuel in tanks'], ['shop', 'Shop stock'], ['customers', 'Customers'], ['suppliers', 'Suppliers']];

const card = { backgroundColor: 'var(--card)', borderColor: 'var(--border)' };
const muted = { color: 'var(--muted-foreground)' };
const num = (s: string) => (s.trim() === '' ? NaN : Number(s.replace(/,/g, '')));
const litresFmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 3 });

export default function OpeningBalancesContent() {
  const can = useCan();
  const { showToast } = useToast();
  const askedCustomer = useQueryParam('customer');
  const allowed = can('opening_balance.record');

  const [data, setData] = useState<OpeningOverview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [site, setSite] = useState('');
  const [tab, setTab] = useState<Tab>(askedCustomer ? 'customers' : 'fuel');
  const [asOf, setAsOf] = useState(daysBefore(businessToday(), 1));
  const [busy, setBusy] = useState<string | null>(null);
  const [problems, setProblems] = useState<Record<string, string>>({});
  // Typed-in values, by row: "fuel:<tank>:litres", "cust:<id>:amount" ...
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<OpeningAccount | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [sup, setSup] = useState({ supplierId: '', siteId: '', amount: '', reference: '' });

  const val = (k: string) => draft[k] ?? '';
  const put = (k: string, v: string) => setDraft((d) => ({ ...d, [k]: v }));
  const flag = (k: string, m: string) => setProblems((p) => ({ ...p, [k]: m }));
  const clear = (k: string) => setProblems((p) => { if (!(k in p)) return p; const n = { ...p }; delete n[k]; return n; });

  const load = useCallback(async () => {
    try {
      const q = site ? `site=${site}` : '';
      const o = await api.get<OpeningOverview>(`/api/opening-balances?${q}`);
      setData(o);
      setLoadError(null);
    } catch (e) {
      setLoadError((e as ApiError).message);
    }
  }, [site]);
  useEffect(() => { if (allowed) load(); }, [allowed, load]);

  // A statement line "brought forward" links here with ?customer=.
  useEffect(() => { if (askedCustomer) setTab('customers'); }, [askedCustomer]);
  useEffect(() => {
    if (!askedCustomer || !data) return;
    const a = data.accounts.find((x) => x.kind === 'CUSTOMER' && x.partyId === askedCustomer && !x.voidedAt);
    if (a) setOpen(a);
  }, [askedCustomer, data]);

  /** True when saved; on refusal the server's reason stays beside the button. */
  async function run(key: string, call: () => Promise<unknown>, done: string): Promise<boolean> {
    setBusy(key);
    clear(key);
    try {
      await call();
      showToast(done, 'success');
      setDraft((d) => Object.fromEntries(Object.entries(d).filter(([k]) => !k.startsWith(key + ':'))));
      await load();
      return true;
    } catch (e) {
      flag(key, (e as ApiError).message);
      return false;
    } finally {
      setBusy(null);
    }
  }

  const live = useMemo(() => (data?.accounts ?? []).filter((a) => !a.voidedAt), [data]);
  const voided = useMemo(() => (data?.accounts ?? []).filter((a) => a.voidedAt), [data]);
  const custOpening = useMemo(() => new Map(live.filter((a) => a.kind === 'CUSTOMER').map((a) => [a.partyId, a])), [live]);
  const supOpenings = useMemo(() => live.filter((a) => a.kind === 'SUPPLIER'), [live]);

  const tanks = data?.tanks ?? [];
  const items = data?.items ?? [];
  const customers = data?.customers ?? [];
  const tankSort = useSort(tanks, {
    Tank: (t) => `${t.siteName} ${t.tankCode}`, Product: (t) => t.productName,
    Litres: (t) => t.litres ?? null, 'Value': (t) => (t.litres ?? 0) * (t.unitCost ?? 0),
  });
  const itemSort = useSort(items, { Item: (i) => i.name, Quantity: (i) => i.qty ?? null, Value: (i) => (i.qty ?? 0) * (i.unitCost ?? 0) });
  const custSort = useSort(customers, { Customer: (c) => c.name, Opening: (c) => custOpening.get(c.partyId)?.amount ?? null });
  const itemPage = usePaged(itemSort.sorted);
  const custPage = usePaged(custSort.sorted);

  if (!allowed) {
    return (
      <div className="max-w-md mx-auto mt-16 text-center p-4">
        <p className="text-sm font-semibold text-foreground">Opening balances are recorded by head office or an accountant</p>
        <p className="text-sm mt-2" style={muted}>Ask one of them to enter the figures from the old system before the first shift.</p>
      </div>
    );
  }
  if (loadError) {
    return (
      <div className="max-w-md mx-auto mt-16 text-center p-4">
        <p className="text-sm font-semibold" style={{ color: 'var(--destructive)' }}>Could not load the opening balances</p>
        <p className="text-sm mt-2" style={muted}>{loadError}</p>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  const fuelDone = tanks.filter((t) => t.litres !== null).length;
  const fuelValue = tanks.reduce((s, t) => s + (t.litres ?? 0) * (t.unitCost ?? 0), 0);
  const shopDone = items.filter((i) => i.qty !== null).length;
  const shopValue = items.reduce((s, i) => s + (i.qty ?? 0) * (i.unitCost ?? 0), 0);
  const owedToUs = live.filter((a) => a.kind === 'CUSTOMER').reduce((s, a) => s + a.amount, 0);
  const weOwe = supOpenings.reduce((s, a) => s + a.amount, 0);
  const progress: Record<Tab, string> = {
    fuel: `${fuelDone} of ${tanks.length} tanks`,
    shop: data.shopSiteId ? `${shopDone} of ${items.length} items` : 'choose a station',
    customers: `${custOpening.size} of ${customers.length} customers`,
    suppliers: `${supOpenings.length} recorded`,
  };

  return (
    <div className="p-4 md:p-6 space-y-4 max-w-6xl mx-auto" data-opening-balances>
      <div>
        <h1 className="text-xl font-semibold text-foreground">Opening balances</h1>
        <p className="text-xs mt-1 max-w-2xl" style={muted}>
          What the company had on the day before it started in FCMS, from the old system&apos;s closing figures.
          Each <Term k="opening">opening balance</Term> is entered once and goes into the books against the owner&apos;s equity.
          Cash and bank balances stay in your accounting package.
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <label className="text-xs" style={muted}>
          <span className="block mb-1">As at the end of</span>
          <input type="date" aria-label="As at" className="input-field text-sm" value={asOf} max={businessToday()}
                 onChange={(e) => setAsOf(e.target.value)} data-opening-asof />
        </label>
        {data.sites.length > 1 || site ? (
          <label className="text-xs" style={muted}>
            <span className="block mb-1">Station</span>
            <select aria-label="Station" className="input-field text-sm" value={site} onChange={(e) => setSite(e.target.value)}>
              <option value="">Every station</option>
              {data.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
        ) : null}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" data-opening-summary>
        {[
          ['Fuel in tanks', `${money(fuelValue)}`, progress.fuel],
          ['Shop stock', data.shopSiteId ? `${money(shopValue)}` : '—', progress.shop],
          ['Customers owe', `${money(owedToUs)}`, progress.customers],
          ['Owed to suppliers', `${money(weOwe)}`, progress.suppliers],
        ].map(([label, value, sub]) => (
          <div key={label} className="rounded-xl border p-3" style={card}>
            <p className="text-xs" style={muted}>{label}</p>
            <p className="text-sm font-semibold text-foreground font-mono-nums">{value}</p>
            <p className="text-xs" style={muted}>{sub}</p>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-2" role="tablist">
        {TABS.map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} data-opening-tab={k} onClick={() => setTab(k)}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold"
                  style={{ background: tab === k ? 'var(--primary)' : 'var(--muted)', color: tab === k ? 'var(--primary-foreground)' : 'var(--foreground)' }}>
            {l}
          </button>
        ))}
      </div>

      {/* ── FUEL ── */}
      {tab === 'fuel' && (
        <div className="rounded-xl border overflow-x-auto" style={card} data-opening-fuel>
          <p className="text-xs p-3" style={muted}>
            Litres by the opening dip, and what a litre cost. A tank that already has deliveries or sales is corrected with a{' '}
            <Link href="/stock-counts" className="underline">stock count</Link> instead.
          </p>
          <table className="w-full text-xs stack-sm">
            <thead><tr style={muted}>{['Tank', 'Product', 'Litres', 'Cost per litre', 'Value', ''].map((h) => (h ? tankSort.th(h, 'text-left p-3') : <th key="act" className="p-3" />))}</tr></thead>
            <tbody>
              {tankSort.sorted.map((t) => {
                const key = `fuel-${t.tankId}`;
                const l = num(val(`${key}:litres`)); const c = num(val(`${key}:cost`));
                return (
                  <tr key={t.tankId} className="border-t align-top" style={{ borderColor: 'var(--border)' }} data-opening-row={t.tankCode}>
                    <td className="p-3 text-foreground font-semibold whitespace-nowrap">
                      <Link href={`/inventory/tanks?tank=${t.tankId}`} className="underline-offset-2 hover:underline">{t.tankCode}</Link>
                      <span className="block font-normal" style={muted}>{t.siteName}</span>
                    </td>
                    <td className="p-3" data-label="Product">{t.productName}</td>
                    {t.litres !== null ? (
                      <>
                        <td className="p-3 font-mono-nums" data-label="Litres">{litresFmt(t.litres)}</td>
                        <td className="p-3 font-mono-nums" data-label="Cost per litre">{money(t.unitCost ?? 0)}</td>
                        <td className="p-3 font-mono-nums font-semibold" data-label="Value">{money((t.litres) * (t.unitCost ?? 0))}</td>
                        <td className="p-3" style={muted}>As at {t.asOf}{t.recordedByName ? `, ${t.recordedByName}` : ''}</td>
                      </>
                    ) : t.hasHistory ? (
                      <td colSpan={4} className="p-3" style={muted}>Already has stock movements: correct it with a stock count.</td>
                    ) : (
                      <>
                        <td className="p-3" data-label="Litres"><input aria-label={`Litres in ${t.tankCode}`} className="input-field w-28" inputMode="decimal"
                               value={val(`${key}:litres`)} onChange={(e) => put(`${key}:litres`, e.target.value)} /></td>
                        <td className="p-3" data-label="Cost per litre"><input aria-label={`Cost per litre for ${t.tankCode}`} className="input-field w-28" inputMode="decimal"
                               value={val(`${key}:cost`)} onChange={(e) => put(`${key}:cost`, e.target.value)} /></td>
                        <td className="p-3 font-mono-nums" data-label="Value">{l > 0 && c > 0 ? money(l * c) : '—'}</td>
                        <td className="p-3">
                          <button type="button" className="btn-primary px-3 py-1.5 rounded-lg text-xs font-semibold" disabled={busy === key}
                                  onClick={() => (l > 0 && c > 0
                                    ? run(key, () => api.post('/api/opening-balances/fuel', { tankId: t.tankId, litres: l, unitCost: c, asOf }), `${t.tankCode}: ${litresFmt(l)} L recorded`)
                                    : flag(key, 'Enter the litres in the tank and what a litre cost.'))}>
                            Record
                          </button>
                          <FormProblem msg={problems[key]} />
                        </td>
                      </>
                    )}
                  </tr>
                );
              })}
              {tanks.length === 0 && (
                <tr><td colSpan={6} className="p-6 text-center" style={muted}>
                  No tanks yet. Add them in <Link href="/pump-setup" className="underline">pump setup</Link> first.
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* ── SHOP ── */}
      {tab === 'shop' && (
        <div className="rounded-xl border overflow-x-auto" style={card} data-opening-shop>
          {!data.shopSiteId ? (
            <p className="p-6 text-center text-xs" style={muted}>Shop stock is held at each station. Choose a station above to enter its stock.</p>
          ) : (
            <>
              <p className="text-xs p-3" style={muted}>
                How many of each are on the shelf, and what one cost. An item already sold or received here is corrected with a{' '}
                <Link href="/stock-counts" className="underline">stock count</Link>.
              </p>
              <table className="w-full text-xs stack-sm">
                <thead><tr style={muted}>{['Item', 'Quantity', 'Unit cost', 'Value', ''].map((h) => (h ? itemSort.th(h, 'text-left p-3') : <th key="act" className="p-3" />))}</tr></thead>
                <tbody>
                  {itemPage.visible.map((i) => {
                    const key = `shop-${i.itemId}`;
                    const q = num(val(`${key}:qty`)); const c = num(val(`${key}:cost`));
                    return (
                      <tr key={i.itemId} className="border-t align-top" style={{ borderColor: 'var(--border)' }}>
                        <td className="p-3 text-foreground font-semibold">{i.name} <span className="block font-normal" style={muted}>{i.sku}</span></td>
                        {i.qty !== null ? (
                          <>
                            <td className="p-3 font-mono-nums" data-label="Quantity">{litresFmt(i.qty)}</td>
                            <td className="p-3 font-mono-nums" data-label="Unit cost">{money(i.unitCost ?? 0)}</td>
                            <td className="p-3 font-mono-nums font-semibold" data-label="Value">{money(i.qty * (i.unitCost ?? 0))}</td>
                            <td className="p-3" style={muted}>As at {i.asOf}</td>
                          </>
                        ) : i.hasHistory ? (
                          <td colSpan={4} className="p-3" style={muted}>Already moved here: correct it with a stock count.</td>
                        ) : (
                          <>
                            <td className="p-3" data-label="Quantity"><input aria-label={`Quantity of ${i.name}`} className="input-field w-24" inputMode="decimal"
                                   value={val(`${key}:qty`)} onChange={(e) => put(`${key}:qty`, e.target.value)} /></td>
                            <td className="p-3" data-label="Unit cost"><input aria-label={`Unit cost of ${i.name}`} className="input-field w-28" inputMode="decimal"
                                   value={val(`${key}:cost`)} onChange={(e) => put(`${key}:cost`, e.target.value)} /></td>
                            <td className="p-3 font-mono-nums" data-label="Value">{q > 0 && c > 0 ? money(q * c) : '—'}</td>
                            <td className="p-3">
                              <button type="button" className="btn-primary px-3 py-1.5 rounded-lg text-xs font-semibold" disabled={busy === key}
                                      onClick={() => (q > 0 && c > 0
                                        ? run(key, () => api.post('/api/opening-balances/shop', { siteId: data.shopSiteId, itemId: i.itemId, qty: q, unitCost: c, asOf }), `${i.name}: ${q} recorded`)
                                        : flag(key, 'Enter how many are on the shelf and what one cost.'))}>
                                Record
                              </button>
                              <FormProblem msg={problems[key]} />
                            </td>
                          </>
                        )}
                      </tr>
                    );
                  })}
                  {items.length === 0 && (
                    <tr><td colSpan={5} className="p-6 text-center" style={muted}>
                      No shop items yet. Add them in <Link href="/other-stocks" className="underline">other stocks</Link> first.
                    </td></tr>
                  )}
                </tbody>
              </table>
              {itemPage.more}
            </>
          )}
        </div>
      )}

      {/* ── CUSTOMERS ── */}
      {tab === 'customers' && (
        <div className="rounded-xl border overflow-x-auto" style={card} data-opening-customers>
          <p className="text-xs p-3" style={muted}>
            What each customer owed, from the old system&apos;s debtors list. A customer who paid ahead is entered below zero.
            The figure must be dated before the customer&apos;s first sale or payment in FCMS.
          </p>
          <table className="w-full text-xs stack-sm">
            <thead><tr style={muted}>{['Customer', 'Opening', 'Reference', ''].map((h) => (h ? custSort.th(h, 'text-left p-3') : <th key="act" className="p-3" />))}</tr></thead>
            <tbody>
              {custPage.visible.map((c) => {
                const o = custOpening.get(c.partyId);
                const key = `cust-${c.partyId}`;
                const amt = num(val(`${key}:amount`));
                return o ? (
                  <tr key={c.partyId} className="border-t" style={{ borderColor: 'var(--border)' }} data-opening-customer={c.code}
                      {...rowOpen(() => setOpen(o), `${c.name}: open the opening balance`)}>
                    <td className="p-3 text-foreground font-semibold">{c.name} <span className="block font-normal" style={muted}>{c.siteName}</span></td>
                    <td className="p-3 font-mono-nums font-semibold" data-label="Opening">{money(o.amount)}{o.amount < 0 ? ' paid ahead' : ''}</td>
                    <td className="p-3" data-label="Reference">{o.reference}</td>
                    <td className="p-3" style={muted}>As at {o.asOf}</td>
                  </tr>
                ) : (
                  <tr key={c.partyId} className="border-t align-top" style={{ borderColor: 'var(--border)' }} data-opening-customer={c.code}>
                    <td className="p-3 text-foreground font-semibold">{c.name} <span className="block font-normal" style={muted}>{c.siteName}</span></td>
                    <td className="p-3" data-label="Owed (below zero if paid ahead)"><input aria-label={`Opening for ${c.name}`} className="input-field w-32" inputMode="decimal"
                           value={val(`${key}:amount`)} onChange={(e) => put(`${key}:amount`, e.target.value)} /></td>
                    <td className="p-3" data-label="Where the figure comes from"><input aria-label={`Reference for ${c.name}`} className="input-field w-44" placeholder="Debtors list, 30 Nov"
                           value={val(`${key}:ref`)} onChange={(e) => put(`${key}:ref`, e.target.value)} /></td>
                    <td className="p-3">
                      <button type="button" className="btn-primary px-3 py-1.5 rounded-lg text-xs font-semibold" disabled={busy === key}
                              onClick={() => (amt && !Number.isNaN(amt) && val(`${key}:ref`).trim()
                                ? run(key, () => api.post('/api/opening-balances/accounts', { kind: 'CUSTOMER', partyId: c.partyId, siteId: null, asOf, amount: amt, reference: val(`${key}:ref`) }), `${c.name}: ${money(amt)} recorded`)
                                : flag(key, 'Enter the amount owed and where the figure comes from.'))}>
                        Record
                      </button>
                      <FormProblem msg={problems[key]} />
                    </td>
                  </tr>
                );
              })}
              {customers.length === 0 && (
                <tr><td colSpan={4} className="p-6 text-center" style={muted}>
                  No credit customers yet. Add them in <Link href="/credit-customers" className="underline">credit customers</Link> first.
                </td></tr>
              )}
            </tbody>
          </table>
          {custPage.more}
        </div>
      )}

      {/* ── SUPPLIERS ── */}
      {tab === 'suppliers' && (
        <div className="space-y-3" data-opening-suppliers>
          <div className="rounded-xl border overflow-x-auto" style={card}>
            <p className="text-xs p-3" style={muted}>What the company owed each supplier, by the station that owes it. Paid ahead is entered below zero.</p>
            <table className="w-full text-xs stack-sm">
              <thead><tr style={muted}>{['Supplier', 'Station', 'Opening', 'Reference', 'As at'].map((h) => <th key={h} className="text-left p-3">{h}</th>)}</tr></thead>
              <tbody>
                {supOpenings.map((a) => (
                  <tr key={a.id} className="border-t" style={{ borderColor: 'var(--border)' }}
                      {...rowOpen(() => setOpen(a), `${a.partyName}: open the opening balance`)}>
                    <td className="p-3 text-foreground font-semibold">{a.partyName}</td>
                    <td className="p-3" data-label="Station">{a.siteName}</td>
                    <td className="p-3 font-mono-nums font-semibold" data-label="Opening">{money(a.amount)}{a.amount < 0 ? ' paid ahead' : ''}</td>
                    <td className="p-3" data-label="Reference">{a.reference}</td>
                    <td className="p-3" data-label="As at">{a.asOf}</td>
                  </tr>
                ))}
                {supOpenings.length === 0 && (
                  <tr><td colSpan={5} className="p-6 text-center" style={muted}>No supplier balances yet. Enter them below, one per supplier and station.</td></tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="rounded-xl border p-4 space-y-2 max-w-xl" style={card}>
            <h2 className="text-sm font-semibold text-foreground">Record what was owed to a supplier</h2>
            <select aria-label="Supplier" className="input-field w-full text-sm" value={sup.supplierId} onChange={(e) => setSup({ ...sup, supplierId: e.target.value })}>
              <option value="">Choose a supplier</option>
              {data.suppliers.map((s) => <option key={s.partyId} value={s.partyId}>{s.name}</option>)}
            </select>
            {data.sites.length > 1 && (
              <select aria-label="Station that owes" className="input-field w-full text-sm" value={sup.siteId} onChange={(e) => setSup({ ...sup, siteId: e.target.value })}>
                <option value="">Choose the station that owes it</option>
                {data.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            )}
            <div className="grid grid-cols-2 gap-2">
              <input aria-label="Amount owed" className="input-field text-sm" inputMode="decimal" placeholder={`Owed, ${cur()}`}
                     value={sup.amount} onChange={(e) => setSup({ ...sup, amount: e.target.value })} />
              <input aria-label="Supplier reference" className="input-field text-sm" placeholder="Supplier statement, 30 Nov"
                     value={sup.reference} onChange={(e) => setSup({ ...sup, reference: e.target.value })} />
            </div>
            <button type="button" className="btn-primary px-3 py-2 rounded-xl text-sm font-semibold" disabled={busy === 'sup'}
                    onClick={() => {
                      const amt = num(sup.amount);
                      const siteId = data.sites.length > 1 ? sup.siteId : (data.sites[0]?.id ?? '');
                      if (!sup.supplierId || !siteId || !amt || Number.isNaN(amt) || !sup.reference.trim()) {
                        flag('sup', 'Choose the supplier and station, and enter the amount and where it comes from.');
                        return;
                      }
                      run('sup', () => api.post('/api/opening-balances/accounts', { kind: 'SUPPLIER', partyId: sup.supplierId, siteId, asOf, amount: amt, reference: sup.reference }),
                           'Supplier opening recorded').then((ok) => { if (ok) setSup({ supplierId: '', siteId: '', amount: '', reference: '' }); });
                    }}>
              Record supplier opening
            </button>
            <FormProblem msg={problems.sup} />
            {data.suppliers.length === 0 && (
              <p className="text-xs" style={muted}>No suppliers yet. Add them in <Link href="/suppliers" className="underline">suppliers</Link> first.</p>
            )}
          </div>
        </div>
      )}

      {voided.length > 0 && (
        <details className="rounded-xl border p-3 text-xs" style={card}>
          <summary className="cursor-pointer text-foreground font-semibold">Voided ({voided.length})</summary>
          <ul className="mt-2 space-y-1">
            {voided.map((a) => (
              <li key={a.id} style={muted}>
                {a.partyName}: {money(a.amount)} as at {a.asOf}, voided: {a.voidReason}
              </li>
            ))}
          </ul>
        </details>
      )}

      {open && (
        <DetailDrawer
          title={open.partyName}
          subtitle={open.kind === 'CUSTOMER' ? 'Customer opening balance' : 'Supplier opening balance'}
          onClose={() => { setOpen(null); setVoidReason(''); clear('void'); }}
          fields={[
            ['Opening', `${money(open.amount)}${open.amount < 0 ? ' paid ahead' : ''}`],
            ['As at the end of', open.asOf],
            ['Station', open.siteName],
            ['Reference', open.reference],
            ['Recorded by', `${open.recordedByName}, ${dateTime(open.recordedAt)}`],
            ['In the books', open.kind === 'CUSTOMER'
              ? (open.amount > 0 ? 'Receivables (1100) up, owner’s equity (3000) up' : 'Receivables (1100) down, owner’s equity (3000) down')
              : (open.amount > 0 ? 'Payables (2000) up, owner’s equity (3000) down' : 'Payables (2000) down, owner’s equity (3000) up')],
          ]}>
          <div className="space-y-2" data-opening-void>
            <Link href={open.kind === 'CUSTOMER' ? `/credit-customers?customer=${open.partyId}` : `/suppliers?supplier=${open.partyId}`}
                  className="text-xs underline">Open the {open.kind === 'CUSTOMER' ? 'customer' : 'supplier'}&apos;s account</Link>
            <p className="text-xs" style={muted}>A wrong figure is voided and entered again. The void takes it out of the account and out of the books on the same date.</p>
            <textarea aria-label="Why it is wrong" className="input-field w-full text-sm" rows={2} placeholder="Why the figure is wrong"
                      value={voidReason} onChange={(e) => setVoidReason(e.target.value)} />
            <button type="button" className="px-3 py-2 rounded-xl text-sm font-semibold" disabled={busy === 'void'}
                    style={{ background: 'color-mix(in srgb, var(--danger) 12%, transparent)', color: 'var(--danger)' }}
                    onClick={async () => {
                      if (!voidReason.trim()) { flag('void', 'Say why the figure is wrong.'); return; }
                      if (await run('void', () => api.post(`/api/opening-balances/accounts/${open.id}/void`, { reason: voidReason }), 'Opening balance voided')) {
                        setOpen(null); setVoidReason('');
                      }
                    }}>
              Void this opening
            </button>
            <FormProblem msg={problems.void} />
          </div>
        </DetailDrawer>
      )}
    </div>
  );
}
