'use client';
import { rowOpen } from '@/lib/rowOpen';
import DepotLoads, { type LoadFocus } from './DepotLoads';
import DepotPricing from './DepotPricing';
import { cur } from '@/lib/currency';

import { useCan } from '@/lib/useCan';
import { useAuth } from '@/context/AuthContext';
import { isCompanyWide } from '@/lib/roles';
import { businessToday, daysBefore } from '@/lib/dates';
import PartialLoadNotice from '@/components/ui/PartialLoadNotice';
import { Checker, errorCount, fieldStyle, hasErrors } from '@/lib/checks';
import type { Issue } from '@/lib/checks';
import { IssueSummary } from '@/components/ui/Issues';
import React, { useCallback, useEffect, useMemo, useState } from 'react';

import { useToast } from '@/components/ui/Toast';
import { api, ApiError } from '@/lib/api';
import type { FloorPriceRow, PriceRequestRow } from '@/types/api';
import type {
  BelowCostRow,
  CustomerView,
  DashboardOverview,
  DepotDayRow,
  SiteOverviewRow,
  TankInventoryRow,
  TransferRow,
} from '@/types/api';
import { timeOnly } from '@/lib/format';

/**
 * The depot's working day.
 *
 * This replaced a template screen that read one statement and refused every
 * save -- a depot could be looked at but not run. A depot works differently
 * from a station, so it is laid out around the depot's own day:
 *
 *   OPEN THE DAY with a dip on every tank. Bulk trading is measured tank by
 *   tank, and a depot day with no opening dip cannot be reconciled.
 *
 *   LOADS OUT are bulk sales to trade customers, BILLED ON ONE FIGURE: the
 *   meter or the dip. Which one is part of the deal, and the database refuses
 *   a sale whose chosen basis has no figure behind it. The COST travels with
 *   each load, so a load sold below cost is visible the moment it is made --
 *   one such load can erase a month of retail margin.
 *
 *   TRANSFERS move fuel from the depot to a station at cost, so the station's
 *   margin is measured against what the fuel actually cost the company.
 *
 *   CLOSE THE DAY with closing dips. The close is PREVIEWED first: the server
 *   runs it, reports what it would do, and rolls back -- the same discipline
 *   as a station close.
 */
export default function DepotContent() {
  const can = useCan();
  const { user } = useAuth();
  const [partial, setPartial] = useState<string[]>([]);
  const { showToast } = useToast();
  const today = businessToday();
  const monthStart = today.slice(0, 8) + '01';

  const [depots, setDepots] = useState<SiteOverviewRow[]>([]);
  const [depotId, setDepotId] = useState('');
  const [day, setDay] = useState<DepotDayRow | null>(null);
  const [tanks, setTanks] = useState<TankInventoryRow[]>([]);
  const [allTanks, setAllTanks] = useState<TankInventoryRow[]>([]);
  const [customers, setCustomers] = useState<CustomerView[]>([]);
  // The loads panel re-reads when this changes; focus asks it to show a load or a shift.
  const [loadsTick, setLoadsTick] = useState(0);
  const [loadFocus, setLoadFocus] = useState<LoadFocus | null>(null);
  const [transfers, setTransfers] = useState<TransferRow[]>([]);
  const [belowCost, setBelowCost] = useState<BelowCostRow[]>([]);
  // (1260) Head office's floors, and loads below them waiting for approval.
  const [floors, setFloors] = useState<FloorPriceRow[]>([]);
  const [priceRequests, setPriceRequests] = useState<PriceRequestRow[]>([]);
  const [floorReason, setFloorReason] = useState('');
  const [products, setProducts] = useState<{ id: string; code: string }[]>([]);
  // (1280) Stations a depot tank can be shared with.
  const [stations, setStations] = useState<{ id: string; name: string }[]>([]);
  const [shareSel, setShareSel] = useState<Record<string, string>>({});
  const [history, setHistory] = useState<DepotDayRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [openDips, setOpenDips] = useState<Record<string, string>>({});
  // (820) A depot runs day and night shifts.
  const [openLabel, setOpenLabel] = useState<'DAY' | 'NIGHT'>(() => (new Date().getHours() >= 18 || new Date().getHours() < 6 ? 'NIGHT' : 'DAY'));
  const [closeDips, setCloseDips] = useState<Record<string, string>>({});
  const [closeNote, setCloseNote] = useState('');
  const [preview, setPreview] = useState<string | null>(null);
  const [sale, setSale] = useState({
    tankId: '', customerId: '', invoiceNo: '', truckReg: '', driverName: '', destination: '',
    basis: 'METER', litres: '', unitPrice: '', terms: 'CREDIT', seals: '',
  });
  const [xfer, setXfer] = useState({ reference: '', fromTankId: '', toTankId: '', litres: '', truckReg: '', received: '', lossReason: '' });

  const depot = depots.find((d) => d.id === depotId);

  // Find the depots ONCE, and choose the first. This used to happen inside
  // load(): setting the default depot changed load's dependencies, which ran
  // the whole load a second time -- seven requests, twice, on every open.
  useEffect(() => {
    let cancelled = false;
    api.get<DashboardOverview>('/api/v1/dashboard/overview')
      .then((ov) => {
        if (cancelled) return;
        const ds = ov.sites.filter((x) => x.kind === 'DEPOT');
        setDepots(ds);
        setStations(ov.sites.filter((x) => x.kind === 'STATION').map((x) => ({ id: x.id, name: x.name })));
        setDepotId((cur) => cur || ds[0]?.id || '');
        if (ds.length === 0) setLoading(false);
      })
      .catch((e) => {
        if (cancelled) return;
        setLoadError((e as ApiError).message);
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const load = useCallback(async () => {
    if (!depotId) return;
    try {
      const name = depots.find((d) => d.id === depotId)?.name ?? '';
      const [current, tk, cs, tr, bc, hs] = await Promise.all([
        api.get<DepotDayRow | undefined>(`/api/depot/day/current?site=${depotId}`),
        api.get<TankInventoryRow[]>('/api/v1/inventory/tanks'),
        api.get<CustomerView[]>('/api/credit/customers').catch(() => { setPartial((x) => (x.includes('customers and their credit') ? x : [...x, 'customers and their credit'])); return [] as CustomerView[]; }),
        api.get<TransferRow[]>('/api/depot/transfers?days=7'),
        api.get<BelowCostRow[]>(`/api/depot/below-cost?from=${monthStart}&to=${today}`),
        api.get<DepotDayRow[]>(`/api/depot/day/history?site=${depotId}&days=14`),
      ]);
      setDay(current ?? null);
      setAllTanks(tk);
      setTanks(tk.filter((t) => t.site === name));
      setCustomers(cs);
      setLoadsTick((n) => n + 1);
      setTransfers(tr);
      setBelowCost(bc);
      setHistory(hs);
      const [fl, pq, pr] = await Promise.all([
        api.get<FloorPriceRow[]>('/api/depot/floor-prices').catch(() => [] as FloorPriceRow[]),
        api.get<PriceRequestRow[]>('/api/depot/price-requests').catch(() => [] as PriceRequestRow[]),
        api.get<{ id: string; code: string }[]>('/api/v1/products').catch(() => [] as { id: string; code: string }[]),
      ]);
      setFloors(fl); setPriceRequests(pq); setProducts(pr);
      setLoadError(null);
    } catch (e) {
      setLoadError((e as ApiError).message);
    } finally {
      setLoading(false);
    }
  }, [depotId, depots, today, monthStart]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (done: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      await load();
      showToast(done, 'success');
    } catch (e) {
      showToast((e as ApiError).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  // Every tank, 0 included. This kept only dips above zero, dropping a blank
  // tank silently and making an empty one impossible to record.
  const undipped = (m: Record<string, string>) =>
    tanks.filter((t) => !(m[t.id] !== undefined && m[t.id].trim() !== '' && Number.isFinite(Number(m[t.id]))));
  const missingMsg = (m: Record<string, string>) =>
    `Dip every tank - ${undipped(m).map((t) => t.code).join(', ')} ${undipped(m).length === 1 ? 'has' : 'have'} none. An empty tank is dipped as 0.`;
  const dipsFrom = (m: Record<string, string>) =>
    tanks
      .map((t) => ({
        tankId: t.id, productLitres: Number(m[t.id]),
        waterLitres: null, dipMm: null, waterDipMm: null, varianceReason: null,
      }));

  // Declared before the checks below, which call it while rendering.
  const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 0 });
  // ---- what is missing or does not add up, form by form ----
  const [tried, setTried] = useState<Record<string, boolean>>({});
  const tryForm = (k: string) => setTried((t) => ({ ...t, [k]: true }));
  const dipIssues = (m: Record<string, string>, when: string): Issue[] => {
    const c = new Checker();
    for (const t of tanks) {
      const f = `dip:${t.id}`;
      const v = c.number(f, m[t.id], `${t.code}: the ${when} dip (0 if empty)`, { min: 0 });
      if (v === null) continue;
      if (v > t.capacityLitres) { c.error(f, `${t.code}: ${v.toLocaleString()} L is more than the tank holds (${t.capacityLitres.toLocaleString()} L)`); continue; }
      if (v > t.safeFill) c.warn(f, `${t.code}: above its safe fill of ${t.safeFill.toLocaleString()} L`);
      const diff = v - t.currentLitres;
      if (Math.abs(diff) > Math.max(100, t.capacityLitres * 0.005))
        c.warn(f, `${t.code}: ${diff > 0 ? '+' : ''}${Math.round(diff).toLocaleString()} L against the book (${Math.round(t.currentLitres).toLocaleString()} L) - re-dip; at depot volumes this is a lot of fuel`);
    }
    return c.issues;
  };
  const depotIssues = useMemo(() => {
    const out: Record<string, Issue[]> = { open: dipIssues(openDips, 'opening'), close: dipIssues(closeDips, 'closing') };
    { // a load out
      const c = new Checker(); const tk = tanks.find((t) => t.id === sale.tankId); const cust = customers.find((x) => x.id === sale.customerId);
      c.required('tank', sale.tankId, 'The tank'); c.required('customer', sale.customerId, 'The customer');
      c.required('invoice', sale.invoiceNo, 'The invoice number'); c.required('truck', sale.truckReg, 'The truck');
      const l = c.number('litres', sale.litres, sale.basis === 'METER' ? 'The metered litres' : 'The dipped litres', { positive: true });
      const pr = c.number('price', sale.unitPrice, 'The price per litre', { positive: true });
      if (l !== null && tk && l > tk.currentLitres) c.error('litres', `${tk.code} holds ${Math.round(tk.currentLitres).toLocaleString()} L on the book - this load is more than that`);
      if (l !== null && pr !== null && cust && sale.terms === 'CREDIT' && l * pr > cust.headroom)
        c.warn('customer', `${cur()} ${fmt(l * pr)} is over ${cust.name}'s credit left (${cur()} ${fmt(Math.max(0, cust.headroom))}) - it will be flagged`);
      out.load = c.issues;
    }
    { // a transfer to a station
      const c = new Checker(); const from = tanks.find((t) => t.id === xfer.fromTankId); const to = allTanks.find((t) => t.id === xfer.toTankId);
      c.required('reference', xfer.reference, 'The reference');
      c.required('from', xfer.fromTankId, 'The depot tank'); c.required('to', xfer.toTankId, 'The station tank');
      const l = c.number('litres', xfer.litres, 'The litres', { positive: true });
      if (l !== null && from && l > from.currentLitres) c.error('litres', `${from.code} holds ${Math.round(from.currentLitres).toLocaleString()} L - not ${l.toLocaleString()}`);
      if (l !== null && to && to.currentLitres + l > to.capacityLitres)
        c.error('litres', `${to.site} ${to.code} has room for ${Math.max(0, Math.round(to.capacityLitres - to.currentLitres)).toLocaleString()} L - this would overfill it`);
      else if (l !== null && to && to.currentLitres + l > to.safeFill) c.warn('litres', `Takes ${to.site} ${to.code} above its safe fill`);
      out.xfer = c.issues;
    }
    return out;
  }, [tanks, allTanks, customers, openDips, closeDips, sale, xfer, dipIssues, fmt]);
  const gate = (k: string): boolean => {
    tryForm(k);
    if (hasErrors(depotIssues[k])) { showToast(`Fix the ${errorCount(depotIssues[k])} thing(s) marked in red`, 'error'); return false; }
    return true;
  };

  const stationTanks = useMemo(() => allTanks.filter((t) => t.site !== depot?.name), [allTanks, depot]);
  const card = { backgroundColor: 'var(--card)', borderColor: 'var(--border)' };
  const btn = { background: 'color-mix(in srgb, var(--primary) 12%, transparent)', color: 'var(--primary)' };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }
  if (loadError) {
    return (
      <div className="max-w-md mx-auto mt-16 text-center">
        <p className="text-sm font-semibold" style={{ color: 'var(--destructive)' }}>Could not load the depot</p>
        <p className="text-sm mt-2" style={{ color: 'var(--muted-foreground)' }}>{loadError}</p>
      </div>
    );
  }
  if (depots.length === 0) {
    // A station's staff see their own site only: for them an empty list says
    // nothing about whether the company has a depot.
    const companyWide = !user || isCompanyWide(user.role);
    return (
      <div className="max-w-md mx-auto mt-16 text-center">
        <p className="text-sm font-semibold text-foreground">{companyWide ? 'No depot in this company' : 'No depot on this account'}</p>
        <p className="text-sm mt-2" style={{ color: 'var(--muted-foreground)' }}>
          {companyWide
            ? 'Head office sets one up in Administration, under Depot.'
            : 'This account sees its own station. A depot is opened by head office and by the depot\'s own staff.'}
        </p>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6 space-y-4 max-w-6xl mx-auto">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-foreground">Depot</h1>
          <p className="text-xs mt-1" style={{ color: 'var(--muted-foreground)' }}>
            {day ? `Day open since ${timeOnly(day.openedAt)}` : 'The depot day is closed.'}
          </p>
        </div>
        {depots.length > 1 && (
          <select className="input-field text-xs" value={depotId} onChange={(e) => setDepotId(e.target.value)}>
            {depots.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        )}
      </div>

      {/* ── THE DAY ── */}
      {/* Only someone the server lets open a day is offered the form. */}
      {!day && can('shift.open') && (
        <div className="rounded-xl border p-4 space-y-3" style={card}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-foreground">Open a depot shift</h2>
            <select className="input-field text-xs" style={{ width: 'auto' }} value={openLabel} aria-label="Which shift"
                    onChange={(e) => setOpenLabel(e.target.value as 'DAY' | 'NIGHT')}>
              <option value="DAY">Day shift</option>
              <option value="NIGHT">Night shift</option>
            </select>
          </div>
          <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
            Dip every tank first. A shift with no opening dip cannot be reconciled: its close is measured against these.
          </p>
          <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))' }}>
            {tanks.map((t) => (
              <label key={t.id} className="flex items-center justify-between gap-2 text-xs">
                <span>{t.code} · {t.gradeCode}</span>
                <input type="number" min={0} placeholder="Litres" className="input-field w-28 text-right"
                       style={fieldStyle(depotIssues.open, `dip:${t.id}`, !!tried.open)} value={openDips[t.id] ?? ''} onChange={(e) => setOpenDips((p) => ({ ...p, [t.id]: e.target.value }))} />
              </label>
            ))}
          </div>
          <IssueSummary issues={depotIssues.open} tried={!!tried.open} />
          <button disabled={busy} className="w-full py-2 rounded-lg text-xs font-semibold" style={btn}
                  onClick={() => {
                    if (!gate('open')) return;
                    const dips = dipsFrom(openDips);
                    void run(`Depot ${openLabel.toLowerCase()} shift opened`, () =>
                      api.post<unknown>('/api/depot/day/open', { siteId: depotId, dips, label: openLabel },
                        // A double tap is one shift; a day shift and then a night shift are two.
                        { idempotencyKey: `depot-open-${depotId}-${today}-${openLabel}-${Math.floor(Date.now() / 60000)}` }));
                  }}>
            Open the {openLabel === 'DAY' ? 'day' : 'night'} shift
          </button>
        </div>
      )}

      {day && (
        <>
          <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))' }}>
            {[
              ['Loads out', `${day.loads}`],
              ['Litres out', `${fmt(day.litresOut)} L`],
              ['Revenue', `${cur()} ${fmt(day.revenue)}`],
              // Margin only with report.view: the server sends null otherwise.
              ...(day.margin === null ? [] : [['Margin', `${cur()} ${fmt(day.margin)}`]]),
              ['Below cost', `${day.loadsBelowCost}`],
              ['Transferred', `${fmt(day.transferLitres)} L`],
            ].map(([k, v]) => (
              <div key={k} className="rounded-xl border p-3" style={card}>
                <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>{k}</p>
                <p className="text-sm font-bold mt-1"
                   style={{ color: k === 'Below cost' && day.loadsBelowCost > 0 ? 'var(--danger)' : k === 'Margin' && (day.margin ?? 0) < 0 ? 'var(--danger)' : 'var(--foreground)' }}>
                  {v}
                </p>
              </div>
            ))}
          </div>

          <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(320px,1fr))' }}>
            {/* ── A LOAD OUT ── */}
            <div className="rounded-xl border p-4 space-y-2" style={card}>
              <h2 className="text-sm font-semibold text-foreground">Record a load</h2>
              <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
                A bulk sale to a trade customer, billed on the meter or the dip - whichever the deal says.
              </p>
              <select className="input-field w-full text-xs" value={sale.tankId} onChange={(e) => setSale({ ...sale, tankId: e.target.value })}>
                <option value="">From tank...</option>
                {tanks.map((t) => <option key={t.id} value={t.id}>{t.code} · {t.gradeCode} · {fmt(t.currentLitres)} L</option>)}
              </select>
              <select className="input-field w-full text-xs" value={sale.customerId} onChange={(e) => setSale({ ...sale, customerId: e.target.value })}>
                <option value="">Customer...</option>
                {/* Remaining credit shown BEFORE loading -- the only point where going
                    over the limit can still be prevented. It now includes what the
                    customer owes at the depot as well as the pump (migration 440). */}
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>{c.name} - credit left {fmt(Math.max(0, c.headroom))}</option>
                ))}
              </select>
              <div className="grid grid-cols-2 gap-2">
                <input placeholder="Invoice no." className="input-field text-xs" value={sale.invoiceNo} onChange={(e) => setSale({ ...sale, invoiceNo: e.target.value })} />
                <input placeholder="Truck reg" className="input-field text-xs" value={sale.truckReg} onChange={(e) => setSale({ ...sale, truckReg: e.target.value })} />
                <input placeholder="Driver" className="input-field text-xs" value={sale.driverName} onChange={(e) => setSale({ ...sale, driverName: e.target.value })} />
                <input placeholder="Destination" className="input-field text-xs" value={sale.destination} onChange={(e) => setSale({ ...sale, destination: e.target.value })} />
                <select className="input-field text-xs" value={sale.basis} onChange={(e) => setSale({ ...sale, basis: e.target.value })}>
                  <option value="METER">Billed on the meter</option>
                  <option value="DIP">Billed on the dip</option>
                </select>
                <input type="number" min={0} placeholder={sale.basis === 'METER' ? 'Metered litres' : 'Dipped litres'}
                       className="input-field text-xs" value={sale.litres} onChange={(e) => setSale({ ...sale, litres: e.target.value })} />
                <input type="number" min={0} placeholder="Price per litre" className="input-field text-xs" value={sale.unitPrice} onChange={(e) => setSale({ ...sale, unitPrice: e.target.value })} />
                <select className="input-field text-xs" value={sale.terms} onChange={(e) => setSale({ ...sale, terms: e.target.value })}>
                  <option value="CREDIT">On account</option>
                  <option value="CASH">Cash</option>
                  <option value="PREPAID">Prepaid</option>
                </select>
              </div>
              {(() => {
                const cust = customers.find((c) => c.id === sale.customerId);
                const amount = Number(sale.litres) * Number(sale.unitPrice);
                return cust && sale.terms === 'CREDIT' && amount > 0 && amount > cust.headroom ? (
                  <p className="text-xs font-semibold" style={{ color: 'var(--danger)' }}>
                    This load of {cur()} {fmt(amount)} is over {cust.name}&apos;s remaining credit of {cur()} {fmt(Math.max(0, cust.headroom))}.
                    It will be recorded and flagged - decide before the truck is loaded.
                  </p>
                ) : null;
              })()}
              <input placeholder="Seal numbers, comma separated" className="input-field w-full text-xs" value={sale.seals} onChange={(e) => setSale({ ...sale, seals: e.target.value })} />
              {(() => {
                // (1260) Below head office's floor: ask, or use the approval.
                const tk = tanks.find((t) => t.id === sale.tankId);
                const fl = tk ? (floors.find((f) => f.productCode === tk.gradeCode && f.siteId === depotId)
                  ?? floors.find((f) => f.productCode === tk.gradeCode && f.siteId === null)) : undefined;
                const price = Number(sale.unitPrice);
                if (!fl || !(price > 0) || price >= fl.unitPrice) return null;
                const ok = priceRequests.find((r) => r.status === 'APPROVED' && r.customerId === sale.customerId
                  && r.productCode === tk?.gradeCode && r.unitPrice === price);
                const waiting = priceRequests.find((r) => r.status === 'PENDING' && r.customerId === sale.customerId
                  && r.productCode === tk?.gradeCode && r.unitPrice === price);
                return (
                  <div className="rounded-lg border p-2 text-xs space-y-1" style={{ borderColor: 'var(--warning, #d97706)' }} data-below-floor>
                    <div>{price.toLocaleString()} is below head office&apos;s floor of {fl.unitPrice.toLocaleString()} for {tk?.gradeCode}.</div>
                    {ok ? <div>Head office approved this price for this customer. The load can go out once.</div>
                      : waiting ? <div>Waiting for head office ({waiting.requestedByName} asked). The load goes out once they approve.</div>
                      : (<>
                          <input placeholder="Why does this customer pay less? (head office reads this)" className="input-field w-full text-xs" value={floorReason} onChange={(e) => setFloorReason(e.target.value)} />
                          <button disabled={busy || floorReason.trim().length < 10 || !sale.customerId} className="w-full py-1.5 rounded-lg text-xs font-semibold" style={btn}
                                  onClick={() => void run('Sent to head office for approval', async () => {
                                    await api.post('/api/depot/price-requests', { tankId: sale.tankId, customerId: sale.customerId, unitPrice: price, litres: Number(sale.litres) || 1, reason: floorReason.trim() });
                                    setFloorReason('');
                                  })}>
                            Ask head office
                          </button>
                        </>)}
                  </div>
                );
              })()}
              <IssueSummary issues={depotIssues.load} tried={!!tried.load} />
              <button disabled={busy} className="w-full py-2 rounded-lg text-xs font-semibold" style={btn}
                      onClick={() => {
                        const litres = Number(sale.litres); const price = Number(sale.unitPrice);
                        const tkf = tanks.find((t) => t.id === sale.tankId);
                        const approved = priceRequests.find((r) => r.status === 'APPROVED' && r.customerId === sale.customerId
                          && r.productCode === tkf?.gradeCode && r.unitPrice === price);
                        if (!gate('load')) return;
                        void run('Load recorded', () =>
                          api.post<unknown>('/api/depot/bulk-sales', {
                            tankId: sale.tankId, customerId: sale.customerId,
                            invoiceNo: sale.invoiceNo.trim(), truckReg: sale.truckReg.trim().toUpperCase(),
                            driverName: sale.driverName.trim() || null, destination: sale.destination.trim() || null,
                            // The figure for the chosen basis only. A sale billed on
                            // the dip with no dip behind it is refused.
                            meteredLitres: sale.basis === 'METER' ? litres : null,
                            dippedLitres: sale.basis === 'DIP' ? litres : null,
                            basis: sale.basis, unitPrice: price, paymentTerms: sale.terms,
                            sealNumbers: sale.seals.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean),
                            priceRequestId: approved?.id ?? null,
                          }, { idempotencyKey: `bulk-${sale.invoiceNo.trim()}` }));
                      }}>
                Record load
              </button>
            </div>

            {/* ── A TRANSFER ── */}
            <div className="rounded-xl border p-4 space-y-2" style={card}>
              <h2 className="text-sm font-semibold text-foreground">Transfer to a station</h2>
              <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
                Moved at cost, so the station&apos;s margin is measured against what the fuel really cost.
              </p>
              <input placeholder="Reference" className="input-field w-full text-xs" value={xfer.reference} onChange={(e) => setXfer({ ...xfer, reference: e.target.value })} />
              <select className="input-field w-full text-xs" value={xfer.fromTankId} onChange={(e) => setXfer({ ...xfer, fromTankId: e.target.value })}>
                <option value="">From depot tank...</option>
                {tanks.map((t) => <option key={t.id} value={t.id}>{t.code} · {t.gradeCode}</option>)}
              </select>
              <select className="input-field w-full text-xs" value={xfer.toTankId} onChange={(e) => setXfer({ ...xfer, toTankId: e.target.value })}>
                <option value="">To station tank...</option>
                {stationTanks
                  .filter((t) => !xfer.fromTankId || t.gradeCode === tanks.find((d) => d.id === xfer.fromTankId)?.gradeCode)
                  .map((t) => <option key={t.id} value={t.id}>{t.site} · {t.code} · {t.gradeCode}</option>)}
              </select>
              <div className="grid grid-cols-2 gap-2">
                <input type="number" min={0} placeholder="Litres" className="input-field text-xs" value={xfer.litres} onChange={(e) => setXfer({ ...xfer, litres: e.target.value })} />
                <input placeholder="Truck reg" className="input-field text-xs" value={xfer.truckReg} onChange={(e) => setXfer({ ...xfer, truckReg: e.target.value })} />
              </div>
              {/* (1250) What reached the station; less than was sent needs a reason. */}
              <div className="grid grid-cols-2 gap-2">
                <input type="number" min={0} placeholder="Received at the station (all, if blank)" className="input-field text-xs" value={xfer.received} onChange={(e) => setXfer({ ...xfer, received: e.target.value })} />
                {xfer.received !== '' && Number(xfer.received) < Number(xfer.litres) && (
                  <input placeholder="What happened to the missing litres?" className="input-field text-xs" value={xfer.lossReason} onChange={(e) => setXfer({ ...xfer, lossReason: e.target.value })} />
                )}
              </div>
              <IssueSummary issues={depotIssues.xfer} tried={!!tried.xfer} />
              <button disabled={busy} className="w-full py-2 rounded-lg text-xs font-semibold" style={btn}
                      onClick={() => {
                        if (!gate('xfer')) return;
                        void run('Transfer recorded', () =>
                          api.post<unknown>('/api/depot/transfers', {
                            reference: xfer.reference.trim(), fromTankId: xfer.fromTankId, toTankId: xfer.toTankId,
                            litres: Number(xfer.litres), truckReg: xfer.truckReg.trim().toUpperCase() || null,
                            receivedLitres: xfer.received === '' ? null : Number(xfer.received),
                            lossReason: xfer.lossReason.trim() || null,
                          }, { idempotencyKey: `xfer-${xfer.reference.trim()}` }));
                      }}>
                Record transfer
              </button>
            </div>
          </div>

          {['head-office', 'system-admin'].includes(user?.role ?? '') && tanks.length > 0 && (
            <div className="rounded-xl border p-4 space-y-2" style={card} data-shared-tanks>
              <h2 className="text-sm font-semibold text-foreground">Tanks a station also draws from</h2>
              <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
                One tank, one stock. The station&apos;s close judges it, counting the depot&apos;s loads; what the station sells moves to its books at cost.
              </p>
              {tanks.map((t) => (
                <div key={t.id} className="flex items-center gap-2 text-xs">
                  <span className="w-32">{t.code} · {t.gradeCode}</span>
                  <span className="w-40" style={{ color: 'var(--muted-foreground)' }}>{t.sharedWith ? `Shared with ${t.sharedWith}` : 'Depot only'}</span>
                  <select className="input-field text-xs" value={shareSel[t.id] ?? ''} onChange={(e) => setShareSel({ ...shareSel, [t.id]: e.target.value })}>
                    <option value="">Choose...</option>
                    {stations.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
                    <option value="none">Stop sharing</option>
                  </select>
                  <button disabled={busy || !shareSel[t.id]} className="px-2 py-1 rounded text-xs font-semibold" style={btn}
                          onClick={() => void run(shareSel[t.id] === 'none' ? 'Tank no longer shared' : 'Tank shared', () =>
                            api.post(`/api/admin/tanks/${t.id}/share`, { siteId: shareSel[t.id] === 'none' ? null : shareSel[t.id] }))}>
                    Save
                  </button>
                </div>
              ))}
            </div>
          )}

          <DepotPricing role={user?.role ?? ''} products={products} floors={floors} requests={priceRequests} onChange={() => void load()} />

          {/* ── CLOSE THE DAY ── */}
          <div className="rounded-xl border p-4 space-y-3" style={card}>
            <h2 className="text-sm font-semibold text-foreground">Close the depot day</h2>
            <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))' }}>
              {tanks.map((t) => (
                <label key={t.id} className="flex items-center justify-between gap-2 text-xs">
                  <span>{t.code} · {t.gradeCode} closing</span>
                  <input type="number" min={0} placeholder="Litres" className="input-field w-28 text-right"
                         style={fieldStyle(depotIssues.close, `dip:${t.id}`, !!tried.close)} value={closeDips[t.id] ?? ''} onChange={(e) => { setCloseDips((p) => ({ ...p, [t.id]: e.target.value })); setPreview(null); }} />
                </label>
              ))}
            </div>
            <input placeholder="Note (optional)" className="input-field w-full text-xs" value={closeNote} onChange={(e) => setCloseNote(e.target.value)} />
            <IssueSummary issues={depotIssues.close} tried={!!tried.close} />
            <div className="grid grid-cols-2 gap-2">
              <button disabled={busy} className="py-2 rounded-lg text-xs font-semibold" style={btn}
                      onClick={async () => {
                        
                        if (!gate('close')) return;
                        setBusy(true);
                        try {
                          // Runs the real close and rolls it back.
                          const r = await api.post<unknown>(`/api/depot/day/${day.shiftId}/close?preview=true`, {
                            dips: dipsFrom(closeDips), reason: 'SCHEDULED', note: closeNote.trim() || null,
                          });
                          setPreview(JSON.stringify(r, null, 2));
                        } catch (e) {
                          showToast((e as ApiError).message, 'error');
                        } finally {
                          setBusy(false);
                        }
                      }}>
                Check the close
              </button>
              <button disabled={busy || preview === null} className="py-2 rounded-lg text-xs font-semibold"
                      style={{ background: preview === null ? 'var(--muted)' : 'var(--success)', color: preview === null ? 'var(--muted-foreground)' : '#fff' }}
                      onClick={() => {
                        if (!gate('close')) return;
                        void run(`Depot ${day.label === 'NIGHT' ? 'night' : 'day'} shift closed`, () =>
                        api.post<unknown>(`/api/depot/day/${day.shiftId}/close`, {
                          dips: dipsFrom(closeDips), reason: 'SCHEDULED', note: closeNote.trim() || null,
                        }, { idempotencyKey: `depot-close-${day.shiftId}` }));
                      }}>
                Close the {day.label === 'NIGHT' ? 'night' : 'day'} shift
              </button>
            </div>
            {preview && (
              <pre className="text-xs p-3 rounded-lg overflow-x-auto" style={{ background: 'var(--muted)', color: 'var(--foreground)' }}>
                {preview}
              </pre>
            )}
          </div>
        </>
      )}

      {/* ── WHAT HAPPENED ── */}
      {depotId && <DepotLoads depotId={depotId} refresh={loadsTick} focus={loadFocus} />}

      {belowCost.length > 0 && (
        <div className="rounded-xl border p-4 space-y-1" style={{ ...card, borderColor: 'var(--danger)' }}>
          <h2 className="text-sm font-semibold" style={{ color: 'var(--danger)' }}>Sold below cost this month</h2>
          <p className="text-xs mb-1" style={{ color: 'var(--muted-foreground)' }}>
            One load below cost can erase a month of retail margin.
          </p>
          {belowCost.map((b) => (
            <p key={b.id} className="text-xs" style={{ color: 'var(--muted-foreground)' }} data-below-cost={b.id}
               {...rowOpen(() => setLoadFocus({ kind: 'load', id: b.id, date: daysBefore(b.loadedAt.slice(0, 10), 1), n: Date.now() }), `Open load ${b.invoiceNo}`)}>
              <span className="text-foreground">{b.invoiceNo}</span> · {b.customerName} · {fmt(b.litres)} L {b.productCode}
              {' '}at {fmt(b.unitPrice)} against cost {fmt(b.unitCost)} · <span style={{ color: 'var(--danger)' }}>{cur()} {fmt(b.margin)}</span>
            </p>
          ))}
        </div>
      )}

      <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(320px,1fr))' }}>
        <div className="rounded-xl border p-4 space-y-1" style={card}>
          <h2 className="text-sm font-semibold text-foreground">Transfers, last 7 days</h2>
          {transfers.map((t) => (
            <p key={t.id} className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
              <span className="text-foreground">{t.reference}</span> · {fmt(t.litres)} L {t.productCode} · {t.fromTank} → {t.toSite} {t.toTank}
              {t.value !== null && <>{' '}· {cur()} {fmt(t.value)} at cost</>}
              {t.receivedLitres < t.litres && <>{' '}· {fmt(t.litres - t.receivedLitres)} L lost on the way ({t.lossReason})</>}
            </p>
          ))}
          {transfers.length === 0 && <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>None.</p>}
        </div>
        <div className="rounded-xl border p-4 space-y-1" style={card}>
          <h2 className="text-sm font-semibold text-foreground">Recent depot shifts</h2>
          {history.map((h) => (
            <p key={h.shiftId} className="text-xs" style={{ color: 'var(--muted-foreground)' }} data-depot-shift={h.shiftId}
               {...rowOpen(() => setLoadFocus({ kind: 'shift', day: h, n: Date.now() }), `Show the loads of the ${h.label === 'NIGHT' ? 'night' : 'day'} shift of ${h.businessDate}`)}>
              <span className="text-foreground">{h.businessDate}, {h.label === 'NIGHT' ? 'night' : 'day'}</span> · {h.loads} {h.loads === 1 ? 'load' : 'loads'} · {fmt(h.litresOut)} L
              {h.margin !== null && <>{' '}· margin <span style={{ color: h.margin < 0 ? 'var(--danger)' : 'var(--foreground)' }}>{cur()} {fmt(h.margin)}</span></>}
              {h.state !== 'OPEN' ? '' : ' · open'}
            </p>
          ))}
          {history.length === 0 && <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>No depot shifts yet.</p>}
        </div>
      </div>
      <PartialLoadNotice missing={partial} />
    </div>
  );
}
