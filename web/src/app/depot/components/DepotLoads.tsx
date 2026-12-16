'use client';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { rowOpen } from '@/lib/rowOpen';
import { useSort } from '@/lib/useSort';
import { usePaged } from '@/lib/usePaged';
import { useQueryParam } from '@/lib/useQueryParam';
import { cur } from '@/lib/currency';
import { businessToday, daysBefore } from '@/lib/dates';
import { api, ApiError } from '@/lib/api';
import { useCan } from '@/lib/useCan';
import DetailDrawer from '@/components/ui/DetailDrawer';
import type { BulkSaleRow, DepotDayRow } from '@/types/api';

/** Something elsewhere on the depot screen asked to show: one load, or one shift's loads. */
export type LoadFocus =
  | { kind: 'load'; id: string; date: string; n: number }
  | { kind: 'shift'; day: DepotDayRow; n: number };

const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 0 });
const marginOf = (l: BulkSaleRow) => (l.unitCost === null ? null : (l.unitPrice - l.unitCost) * l.litres);
const HEADERS = ['Date', 'Invoice', 'Customer', 'Truck', 'Grade', 'Litres', 'Price', 'Cost', 'Margin', 'Amount', 'Terms'];

/**
 * Every load the depot made, for any period: today unless asked. A load opens
 * in a drawer with the meter and the dip side by side, its cost and margin,
 * and who recorded it. Links from the books and customer statements arrive as
 * ?load=<id>&from=<depot day>, so the period always holds the load asked for.
 */
export default function DepotLoads({ depotId, refresh, focus }: {
  depotId: string;
  /** Bumped by the screen after it records something, so the list re-reads. */
  refresh: number;
  focus: LoadFocus | null;
}) {
  const today = businessToday();
  const askedLoad = useQueryParam('load');
  const askedFrom = useQueryParam('from');
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [shift, setShift] = useState<DepotDayRow | null>(null);
  const [rows, setRows] = useState<BulkSaleRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  // Cost and margin are office figures: the server sends them only with
  // report.view, and the table drops the columns rather than show blanks.
  const can = useCan();
  const seesCost = can('report.view');
  const headers = seesCost ? HEADERS : HEADERS.filter((h) => h !== 'Cost' && h !== 'Margin');
  const panel = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (askedFrom && /^\d{4}-\d{2}-\d{2}$/.test(askedFrom)) setFrom(askedFrom);
  }, [askedFrom]);
  useEffect(() => {
    if (askedLoad) setOpenId(askedLoad);
  }, [askedLoad]);

  // A below-cost line opens its load; a past shift shows its own loads.
  useEffect(() => {
    if (!focus) return;
    if (focus.kind === 'load') {
      setShift(null);
      setFrom((f) => (focus.date < f ? focus.date : f));
      setOpenId(focus.id);
    } else {
      setShift(focus.day);
      setFrom(focus.day.businessDate);
      setTo(focus.day.businessDate);
      panel.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [focus]);

  useEffect(() => {
    if (!depotId || from > to) return;
    let cancelled = false;
    api.get<BulkSaleRow[]>(`/api/depot/bulk-sales?from=${from}&to=${to}&site=${depotId}`)
      .then((r) => { if (!cancelled) { setRows(r); setError(null); setLoaded(true); } })
      .catch((e) => { if (!cancelled) { setError((e as ApiError).message); setLoaded(true); } });
    return () => { cancelled = true; };
  }, [depotId, from, to, refresh]);

  // A shift is a time window, not a date: a night shift's loads run past midnight.
  const shown = useMemo(() => {
    if (!shift) return rows;
    const start = new Date(shift.openedAt).getTime();
    const end = shift.closedAt ? new Date(shift.closedAt).getTime() : Infinity;
    return rows.filter((r) => { const t = new Date(r.loadedAt).getTime(); return t >= start && t <= end; });
  }, [rows, shift]);

  const sort = useSort(shown, {
    Date: (l) => l.loadedAt, Invoice: (l) => l.invoiceNo, Customer: (l) => l.customerName,
    Truck: (l) => l.truckReg, Grade: (l) => l.productCode, Litres: (l) => l.litres,
    Price: (l) => l.unitPrice, Cost: (l) => l.unitCost, Margin: (l) => marginOf(l),
    Amount: (l) => l.amount, Terms: (l) => l.paymentTerms,
  });

  // Fifty at a time; the totals count every load in the period.
  const { visible, more } = usePaged(sort.sorted);

  const totals = useMemo(() => {
    let litres = 0, amount = 0, margin = 0, below = 0, unknown = 0;
    for (const l of shown) {
      litres += l.litres; amount += l.amount;
      const m = marginOf(l);
      if (l.belowCost) below += 1;
      if (m === null) unknown += 1; else margin += m;
    }
    return { litres, amount, margin, below, unknown };
  }, [shown]);

  const open = openId ? rows.find((r) => r.id === openId) ?? null : null;
  const missing = openId !== null && loaded && !open && !error;

  const pick = (f: string, t: string) => { setShift(null); setFrom(f); setTo(t); };
  const chip = (label: string, f: string, key: string) => {
    const on = !shift && from === f && to === today;
    return (
      <button type="button" key={key} data-load-period={key} onClick={() => pick(f, today)}
              className="px-2 py-1 rounded-lg text-xs"
              style={{ border: '1px solid var(--border)', background: on ? 'var(--muted)' : 'transparent', color: 'var(--foreground)' }}>
        {label}
      </button>
    );
  };

  const period = shift
    ? `the ${shift.label === 'NIGHT' ? 'night' : 'day'} shift of ${shift.businessDate}`
    : from === to ? (from === today ? 'today' : from) : `${from} to ${to}`;

  return (
    <div ref={panel} className="rounded-xl border overflow-x-auto" data-loads=""
         style={{ background: 'var(--card)', borderColor: 'var(--border)' }}>
      <div className="flex flex-wrap items-center justify-between gap-2 p-3">
        <div>
          <h2 className="text-sm font-semibold text-foreground">Loads, {period}</h2>
          <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>Tap a load for the meter against the dip{seesCost ? ', its cost' : ''} and who recorded it.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {chip('Today', today, 'today')}
          {chip('7 days', daysBefore(today, 6), '7')}
          {chip('30 days', daysBefore(today, 29), '30')}
          <input type="date" aria-label="Loads from" className="input-field text-xs" value={from}
                 onChange={(e) => { setShift(null); setFrom(e.target.value); }} />
          <input type="date" aria-label="Loads to" className="input-field text-xs" value={to}
                 onChange={(e) => { setShift(null); setTo(e.target.value); }} />
          {shift && (
            <button type="button" onClick={() => pick(today, today)} className="px-2 py-1 rounded-lg text-xs"
                    style={{ background: 'var(--muted)', color: 'var(--foreground)' }} data-load-shift="">
              {shift.label === 'NIGHT' ? 'Night' : 'Day'} shift {shift.businessDate} ✕
            </button>
          )}
        </div>
      </div>

      {from > to && <p className="px-3 pb-3 text-xs" style={{ color: 'var(--danger)' }}>The start is after the end.</p>}
      {error && <p className="px-3 pb-3 text-xs" style={{ color: 'var(--danger)' }}>{error}</p>}
      {missing && (
        <p className="px-3 pb-3 text-xs" style={{ color: 'var(--muted-foreground)' }}>
          The load asked for is not in this period, or this depot. Widen the dates to find it.
        </p>
      )}

      {/* Outside the table: centred across eleven columns, it sat off-screen on a phone. */}
      {loaded && shown.length === 0 ? (
        <p className="px-3 pb-4 text-xs" style={{ color: 'var(--muted-foreground)' }} data-loads-empty="">
          No loads {shift ? 'in that shift' : from === today && to === today ? 'today yet' : 'in this period'}.
          {from === today && to === today && !shift ? ' Pick 7 or 30 days to see recent ones.' : ''}
        </p>
      ) : (
      <table className="w-full text-xs">
        <thead>
          <tr style={{ color: 'var(--muted-foreground)' }}>
            {headers.map((h) => sort.th(h, 'text-left p-3'))}
          </tr>
        </thead>
        <tbody>
          {visible.map((l) => {
            const m = marginOf(l);
            return (
              <tr key={l.id} className="border-t" style={{ borderColor: 'var(--border)' }} data-load={l.id}
                  {...rowOpen(() => setOpenId(l.id), `Open load ${l.invoiceNo}`)}>
                <td className="p-3 whitespace-nowrap">{l.businessDate} {(l.loadedClock ?? '')}</td>
                <td className="p-3">{l.invoiceNo}</td>
                <td className="p-3">{l.customerName}</td>
                <td className="p-3">{l.truckReg}</td>
                <td className="p-3">{l.productCode}</td>
                <td className="p-3 font-mono-nums">{fmt(l.litres)}</td>
                <td className="p-3 font-mono-nums" style={{ color: l.belowCost ? 'var(--danger)' : 'var(--foreground)' }}
                    title={l.belowCost ? 'Sold below what the fuel cost' : undefined}>{fmt(l.unitPrice)}</td>
                {seesCost && <td className="p-3 font-mono-nums">{l.unitCost === null ? '—' : fmt(l.unitCost)}</td>}
                {seesCost && <td className="p-3 font-mono-nums" style={{ color: m !== null && m < 0 ? 'var(--danger)' : 'var(--foreground)' }}>{m === null ? '—' : fmt(m)}</td>}
                <td className="p-3 font-mono-nums">{fmt(l.amount)}</td>
                <td className="p-3">{l.paymentTerms === 'CREDIT' ? 'Credit' : l.paymentTerms === 'CASH' ? 'Cash' : l.paymentTerms}</td>
              </tr>
            );
          })}
          {shown.length > 1 && (
            <tr className="border-t font-semibold" style={{ borderColor: 'var(--border)' }} data-load-totals="">
              <td className="p-3" colSpan={5}>
                {shown.length} loads{totals.below > 0 ? `, ${totals.below} below cost` : ''}
              </td>
              <td className="p-3 font-mono-nums">{fmt(totals.litres)}</td>
              <td className="p-3" colSpan={seesCost ? 2 : 1} />
              {seesCost && (
              <td className="p-3 font-mono-nums" style={{ color: totals.margin < 0 ? 'var(--danger)' : 'var(--foreground)' }}
                  title={totals.unknown ? `${totals.unknown} load(s) carry no cost and are left out` : undefined}>
                {fmt(totals.margin)}{totals.unknown ? '*' : ''}
              </td>
              )}
              <td className="p-3 font-mono-nums">{fmt(totals.amount)}</td>
              <td className="p-3" />
            </tr>
          )}
        </tbody>
      </table>
      )}
      {more}

      {open && (
        <DetailDrawer
          title={`Load ${open.invoiceNo}`}
          subtitle={`${open.customerName} · ${open.businessDate} ${(open.loadedClock ?? '')}`}
          onClose={() => setOpenId(null)}
          fields={([
            ['Customer', open.customerName],
            ['Truck', open.truckReg],
            ['Driver', open.driverName],
            ['Destination', open.destination],
            ['Grade', open.productCode],
            ['From tank', open.tankCode],
            ['Depot day', open.businessDate],
            ['Metered', open.meteredLitres === null ? null : `${fmt(open.meteredLitres)} L`],
            ['Dipped', open.dippedLitres === null ? null : `${fmt(open.dippedLitres)} L`],
            ['Billed on', open.basis === 'METER' ? 'the meter' : open.basis === 'DIP' ? 'the dip' : open.basis],
            ['Litres billed', `${fmt(open.litres)} L`],
            ['Price per litre', `${cur()} ${fmt(open.unitPrice)}`],
            ['Cost per litre', open.unitCost === null ? null : `${cur()} ${fmt(open.unitCost)}`],
            ['Amount', `${cur()} ${fmt(open.amount)}`],
            ['Margin', marginOf(open) === null ? null : `${cur()} ${fmt(marginOf(open) as number)}`],
            ['Terms', open.paymentTerms === 'CREDIT' ? 'On account' : open.paymentTerms === 'CASH' ? 'Cash' : open.paymentTerms],
            ['Recorded by', open.recordedByName],
          ] as [string, React.ReactNode][]).filter(([k]) => seesCost || (k !== 'Cost per litre' && k !== 'Margin'))}>
          {open.meteredLitres !== null && open.dippedLitres !== null && open.meteredLitres !== open.dippedLitres && (
            <p className="text-xs" style={{ color: 'var(--muted-foreground)' }} data-load-meter-dip="">
              The meter and the dip differ by {fmt(Math.abs(open.meteredLitres - open.dippedLitres))} L;
              the customer was billed on {open.basis === 'METER' ? 'the meter' : 'the dip'}.
            </p>
          )}
          {open.belowCost && (
            <p className="text-xs" style={{ color: 'var(--danger)' }}>Sold below what the fuel cost.</p>
          )}
          <a href={`/credit-customers?customer=${open.customerId}`} data-load-customer=""
             className="inline-block px-3 py-1.5 rounded-lg text-sm" style={{ background: 'var(--primary)', color: 'var(--primary-foreground)' }}>
            Open {open.customerName}&apos;s statement
          </a>
        </DetailDrawer>
      )}
    </div>
  );
}
