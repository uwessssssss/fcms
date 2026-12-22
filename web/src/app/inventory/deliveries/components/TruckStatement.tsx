'use client';
import React, { useEffect, useMemo, useState } from 'react';
import Term from '@/components/ui/Term';
import TransporterDeductions from './TransporterDeductions';
import { api, ApiError } from '@/lib/api';
import { cur, moneyPlaces } from '@/lib/currency';
import { businessToday } from '@/lib/dates';
import type { TruckStatementRow } from '@/types/api';

/**
 * Each truck's deliveries by the company's rule (810): the delivery note's
 * quantity at 20 C against what went into the tank -- the dip after, less the
 * dip before, plus what the tank sold during the offload.
 *
 * A gain went into stock at no cost. A loss is owed by the transporter, every
 * litre at cost, so the statement is grouped the way the money is chased:
 * transporter, then truck.
 */
export default function TruckStatement() {
  const today = businessToday();
  const [from, setFrom] = useState(() => {
    const d = new Date(today + 'T00:00:00'); d.setDate(d.getDate() - 30); return d.toISOString().slice(0, 10);
  });
  const [to, setTo] = useState(today);
  const [rows, setRows] = useState<TruckStatementRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setLoading(true);
    api.get<TruckStatementRow[]>(`/api/deliveries/trucks?from=${from}&to=${to}`)
      .then((r) => { if (live) { setRows(r); setError(null); } })
      .catch((e) => { if (live) setError((e as ApiError).message); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [from, to]);

  // Transporter, then truck: who owes what, and on which plates.
  const byTransporter = useMemo(() => {
    const m = new Map<string, Map<string, TruckStatementRow[]>>();
    for (const r of rows) {
      if (!m.has(r.transporter)) m.set(r.transporter, new Map());
      const t = m.get(r.transporter)!;
      if (!t.has(r.truckReg)) t.set(r.truckReg, []);
      t.get(r.truckReg)!.push(r);
    }
    return Array.from(m.entries()).map(([name, trucks]) => {
      const list = Array.from(trucks.entries()).map(([reg, lines]) => ({ reg, lines, ...sum(lines) }));
      return { name, trucks: list.sort((a, b) => b.owed - a.owed), ...sum(list.flatMap((t) => t.lines)) };
    }).sort((a, b) => b.owed - a.owed);
  }, [rows]);
  const all = sum(rows);

  const L = (n: number | null) => (n === null ? '—' : n.toLocaleString(undefined, { maximumFractionDigits: 1 }));
  const money = (n: number) => `${cur()} ${n.toLocaleString(undefined, { minimumFractionDigits: moneyPlaces(), maximumFractionDigits: moneyPlaces() })}`;
  const card = { backgroundColor: 'var(--card)', borderColor: 'var(--border)' };
  const muted = { color: 'var(--muted-foreground)' };

  return (
    <div className="space-y-4" data-truck-statement="">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="text-xs max-w-2xl" style={muted}>
          Each delivery note&apos;s quantity at 20°C against what went into the tank: the <Term k="dip">dip</Term> after,
          less the dip before, plus what the tank sold during the offload. A gain went into stock at no cost; a loss is
          owed by the transporter, every litre at cost.
        </p>
        <div className="flex flex-wrap gap-2">
          <input type="date" className="input-field text-xs" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" />
          <input type="date" className="input-field text-xs" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" />
          {/* (1240) The offloading report, to share: printed or as a spreadsheet. */}
          <button type="button" className="btn-secondary px-3 py-1.5 rounded-lg text-xs" disabled={rows.length === 0}
                  onClick={() => printOffloading(rows, from, to)}>Print</button>
          <button type="button" className="btn-secondary px-3 py-1.5 rounded-lg text-xs" disabled={rows.length === 0}
                  onClick={() => exportOffloading(rows, from, to)}>Export CSV</button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border p-4" style={card}>
          <p className="text-sm font-semibold" style={{ color: 'var(--destructive)' }}>Could not load the truck statement</p>
          <p className="text-sm mt-1" style={muted}>{error}</p>
        </div>
      )}

      <TransporterDeductions />

      {!error && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[
            ['Deliveries', `${all.count}`],
            ['Gain, into stock free', `${L(all.gain)} L`],
            ['Loss', `${L(all.loss)} L`],
            ['Owed by transporters', money(all.owed)],
          ].map(([k, v]) => (
            <div key={k} className="rounded-xl border p-4" style={card}>
              <p className="text-xs" style={muted}>{k}</p>
              <p className="text-lg font-bold font-mono-nums text-foreground mt-1">{v}</p>
            </div>
          ))}
        </div>
      )}

      {loading && rows.length === 0 && !error && (
        <div className="flex items-center justify-center h-32">
          <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        </div>
      )}
      {!loading && !error && rows.length === 0 && (
        <div className="rounded-xl border p-6 text-sm" style={{ ...card, ...muted }}>
          No delivery was received between these dates. Choose a wider period, or record a delivery.
        </div>
      )}

      {byTransporter.map((t) => (
        <div key={t.name} className="rounded-xl border overflow-hidden" style={card} data-transporter={t.name}>
          <div className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-3 border-b" style={{ borderColor: 'var(--border)' }}>
            <h3 className="text-sm font-semibold text-foreground">{t.name}</h3>
            <p className="text-xs" style={muted}>
              {t.count} deliver{t.count === 1 ? 'y' : 'ies'}, gain {L(t.gain)} L, loss {L(t.loss)} L,{' '}
              <span className="font-semibold" style={{ color: t.owed > 0 ? 'var(--danger)' : 'var(--foreground)' }}>owes {money(t.owed)}</span>
            </p>
          </div>
          {t.trucks.map((k) => (
            <div key={k.reg} className="border-b last:border-0" style={{ borderColor: 'var(--border)' }} data-truck={k.reg}>
              <button type="button" onClick={() => setOpen(open === `${t.name}|${k.reg}` ? null : `${t.name}|${k.reg}`)}
                      aria-expanded={open === `${t.name}|${k.reg}`}
                      className="w-full flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-left hover:bg-muted/30">
                <span className="text-sm font-medium text-foreground">{k.reg}</span>
                <span className="text-xs font-mono-nums" style={muted}>
                  {k.count} load{k.count === 1 ? '' : 's'}, {L(k.at20)} L at 20°C, {L(k.received)} L in;{' '}
                  {k.gain > 0 && <span style={{ color: 'var(--success)' }}>+{L(k.gain)} L </span>}
                  {k.loss > 0 && <span style={{ color: 'var(--danger)' }}>-{L(k.loss)} L, owes {money(k.owed)}</span>}
                  {k.gain === 0 && k.loss === 0 && 'even'}
                </span>
              </button>
              {open === `${t.name}|${k.reg}` && (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead><tr style={muted}>
                      {['Date', 'Note', 'Site', 'Fuel', 'At 20°C', 'Dip before', 'Expected after', 'Dip after', 'Sold during', 'Into tank', 'Gain / loss', 'Owed', 'Approved'].map((h) =>
                        <th key={h} className={`p-2 ${['Date', 'Note', 'Site', 'Fuel', 'Approved'].includes(h) ? 'text-left' : 'text-right'}`}>{h}</th>)}
                    </tr></thead>
                    <tbody>
                      {k.lines.map((r) => (
                        <tr key={`${r.deliveryId}-${r.tankCode}`} className="border-t" style={{ borderColor: 'var(--border)' }}>
                          <td className="p-2 font-mono-nums">{r.deliveredOn}</td>
                          <td className="p-2">
                            <a href={`/inventory/deliveries?delivery=${r.deliveryId}&from=${String(r.deliveredOn).slice(0, 10)}`} className="font-medium" style={{ color: 'var(--primary)' }}>{r.deliveryNoteNo}</a>
                          </td>
                          <td className="p-2">{r.siteName}</td>
                          <td className="p-2">{r.productCode} ({r.tankCode})</td>
                          <td className="p-2 text-right font-mono-nums">{L(r.at20Litres)}</td>
                          <td className="p-2 text-right font-mono-nums">{L(r.dipBeforeLitres)}</td>
                          <td className="p-2 text-right font-mono-nums">{L(r.expectedAfterLitres ?? null)}</td>
                          <td className="p-2 text-right font-mono-nums">{L(r.dipAfterLitres)}</td>
                          <td className="p-2 text-right font-mono-nums">{L(r.soldDuringLitres)}</td>
                          <td className="p-2 text-right font-mono-nums font-semibold">{L(r.receivedLitres)}</td>
                          <td className="p-2 text-right font-mono-nums" style={{ color: r.lossLitres > 0 ? 'var(--danger)' : r.gainLitres > 0 ? 'var(--success)' : undefined }}>
                            {r.gainLitres > 0 ? `+${L(r.gainLitres)} L` : r.lossLitres > 0 ? `-${L(r.lossLitres)} L` : '0 L'}
                          </td>
                          <td className="p-2 text-right font-mono-nums">{r.lossValue > 0 ? money(r.lossValue) : '—'}</td>
                          <td className="p-2" title={r.approvalNote ?? undefined}>{r.approvedByName ?? 'Waiting'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

function sum(lines: TruckStatementRow[]) {
  return lines.reduce((a, r) => ({
    count: a.count + 1,
    at20: a.at20 + r.at20Litres,
    received: a.received + r.receivedLitres,
    gain: a.gain + r.gainLitres,
    loss: a.loss + r.lossLitres,
    owed: a.owed + r.lossValue,
  }), { count: 0, at20: 0, received: 0, gain: 0, loss: 0, owed: 0 });
}

// (1240) The offloading report, one line per tank (each compartment), to share.
const OFFLOAD_HEAD = ['Date', 'Site', 'Truck', 'Transporter', 'Note', 'Fuel', 'Tank', 'Dip before', 'Note at 20 C',
  'Sold during offload', 'Expected after', 'Dip after', 'Received', 'Gain', 'Loss', 'Owed by transporter', 'Approved by'];
function offloadCells(r: TruckStatementRow): (string | number)[] {
  return [r.deliveredOn, r.siteName, r.truckReg, r.transporter, r.deliveryNoteNo, r.productCode, r.tankCode,
    r.dipBeforeLitres ?? '', r.at20Litres, r.soldDuringLitres, r.expectedAfterLitres ?? '', r.dipAfterLitres ?? '',
    r.receivedLitres, r.gainLitres, r.lossLitres, r.lossValue, r.approvedByName ?? 'Waiting'];
}
function exportOffloading(rows: TruckStatementRow[], from: string, to: string) {
  const esc = (v: string | number) => { const t = String(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const csv = [OFFLOAD_HEAD, ...rows.map(offloadCells)].map((r) => r.map(esc).join(',')).join('\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  const a = document.createElement('a'); a.href = url; a.download = `offloading-${from}-to-${to}.csv`; a.click();
  URL.revokeObjectURL(url);
}
function printOffloading(rows: TruckStatementRow[], from: string, to: string) {
  const w = window.open('', '_blank');
  if (!w) return;
  const h = (t: string | number) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  w.document.write(`<!doctype html><title>Offloading report ${h(from)} to ${h(to)}</title>
<style>body{font:12px sans-serif}table{border-collapse:collapse;width:100%}td,th{border:1px solid #999;padding:3px 5px;text-align:right}td:nth-child(-n+7),th:nth-child(-n+7){text-align:left}</style>
<h2>Offloading report, ${h(from)} to ${h(to)}</h2><table><tr>${OFFLOAD_HEAD.map((x) => `<th>${h(x)}</th>`).join('')}</tr>
${rows.map((r) => `<tr>${offloadCells(r).map((c) => `<td>${h(c)}</td>`).join('')}</tr>`).join('')}</table>`);
  w.document.close(); w.focus(); w.print();
}
