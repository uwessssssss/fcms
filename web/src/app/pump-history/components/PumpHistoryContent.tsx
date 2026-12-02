'use client';
import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Term from '@/components/ui/Term';
import { api, ApiError } from '@/lib/api';
import { rowOpen } from '@/lib/rowOpen';
import { usePaged } from '@/lib/usePaged';
import type { PumpHistory, PumpHistoryRow } from '@/types/api';

/**
 * One pump, shift by shift.
 *
 * The question a manager brings here is about the pump, not the shift: has
 * this pump's electronic head been drifting from its manual meter, and who
 * was holding the nozzle when it did? Each row is one person's holding of one
 * nozzle: both meters at the start and end, the litres each counted, and the
 * gap between them against the company's tolerance. A row opens its shift.
 *
 * Reached from a pump card on Site operations (?site=&pump=).
 */
export default function PumpHistoryContent() {
  const router = useRouter();
  // What the link asked for; false until the address has been read.
  const [asked, setAsked] = useState<{ site: string | null; pump: string | null } | false>(false);
  useEffect(() => {
    try {
      const q = new URLSearchParams(window.location.search);
      setAsked({ site: q.get('site'), pump: q.get('pump') });
    } catch { setAsked({ site: null, pump: null }); }
  }, []);
  const [days, setDays] = useState(30);
  const [data, setData] = useState<PumpHistory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!asked || !asked.pump) return;
    let live = true;
    setLoading(true);
    const site = asked.site ? `&siteId=${encodeURIComponent(asked.site)}` : '';
    api.get<PumpHistory>(`/api/shifts/pump-history?pump=${encodeURIComponent(asked.pump)}&days=${days}${site}`)
      .then((d) => { if (live) { setData(d); setError(null); } })
      .catch((e) => { if (live) setError((e as ApiError).message); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [asked, days]);

  const rows = data?.rows ?? [];
  const { visible, more } = usePaged(rows);
  const tol = data?.toleranceLitres ?? 1;
  const over = (r: PumpHistoryRow) => r.divergenceLitres !== null && Math.abs(r.divergenceLitres) > tol;

  // Per nozzle over the period: litres by each meter, and the holdings beyond tolerance.
  const nozzles = Array.from(new Set(rows.map((r) => r.nozzleCode))).sort().map((code) => {
    const of = rows.filter((r) => r.nozzleCode === code);
    return {
      code,
      product: of[0]?.productCode ?? '',
      manual: of.reduce((a, r) => a + r.manualLitres, 0),
      electronic: of.reduce((a, r) => a + (r.electronicLitres ?? 0), 0),
      gap: of.reduce((a, r) => a + (r.divergenceLitres ?? 0), 0),
      beyond: of.filter(over).length,
      holdings: of.length,
    };
  });

  const card = { backgroundColor: 'var(--card)', borderColor: 'var(--border)' };
  const L = (n: number | null, dp = 1) => (n === null ? '—' : `${n.toLocaleString(undefined, { minimumFractionDigits: dp, maximumFractionDigits: dp })}`);
  const signed = (n: number | null) => {
    if (n === null) return '—';
    const v = Math.round(n * 100) / 100;
    return `${v > 0 ? '+' : ''}${L(v === 0 ? 0 : v, 2)} L`;
  };

  if (asked && !asked.pump) {
    return (
      <div className="p-4 md:p-6 max-w-3xl mx-auto">
        <div className="rounded-xl border p-6 space-y-2" style={card}>
          <h1 className="text-lg font-semibold text-foreground">Pump history</h1>
          <p className="text-sm" style={{ color: 'var(--muted-foreground)' }}>
            Choose a pump to see it shift by shift. Open Site operations and tap a pump.
          </p>
          <a href="/site-operations-detail" className="text-sm font-semibold" style={{ color: 'var(--primary)' }}>Go to Site operations</a>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6 space-y-4 max-w-6xl mx-auto" data-pump-history={data?.pumpCode ?? ''}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-foreground">
            {data ? `Pump ${data.pumpCode}, ${data.siteName}` : 'Pump history'}
          </h1>
          <p className="text-xs mt-1" style={{ color: 'var(--muted-foreground)' }}>
            {data && (data.make || data.serialNo) ? `${[data.make, data.serialNo && `serial ${data.serialNo}`].filter(Boolean).join(', ')}. ` : ''}
            Who held each nozzle, and what both meters counted. The meters may differ by {tol} L.
          </p>
        </div>
        <select className="input-field text-xs w-auto" style={{ width: "auto" }} value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period">
          <option value={7}>Last 7 days</option>
          <option value={30}>Last 30 days</option>
          <option value={92}>Last 3 months</option>
        </select>
      </div>

      {(loading || !asked) && !data && (
        <div className="flex items-center justify-center h-40">
          <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        </div>
      )}

      {error && (
        <div className="rounded-xl border p-4" style={card}>
          <p className="text-sm font-semibold" style={{ color: 'var(--destructive)' }}>Could not load this pump</p>
          <p className="text-sm mt-1" style={{ color: 'var(--muted-foreground)' }}>{error}</p>
        </div>
      )}

      {data && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3" data-pump-nozzles="">
            {nozzles.map((n) => (
              <div key={n.code} className="rounded-xl border p-4 space-y-1" style={card}>
                <p className="text-sm font-semibold text-foreground">Nozzle {n.code}, {n.product}</p>
                <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
                  <Term k="manual">Manual</Term> {L(n.manual)} L, <Term k="electronic">electronic</Term> {L(n.electronic)} L
                </p>
                <p className="text-xs" style={{ color: n.beyond > 0 ? 'var(--danger)' : 'var(--muted-foreground)' }}>
                  {n.beyond > 0
                    ? `${n.beyond} of ${n.holdings} holdings beyond ${tol} L`
                    : `All ${n.holdings} holdings within ${tol} L`}; net gap {signed(n.gap)}
                </p>
              </div>
            ))}
            {nozzles.length === 0 && (
              <div className="rounded-xl border p-4 text-sm sm:col-span-2 lg:col-span-4" style={{ ...card, color: 'var(--muted-foreground)' }}>
                No shift used this pump in this period. Choose a longer period above.
              </div>
            )}
          </div>

          {rows.length > 0 && (
            <div className="rounded-xl border overflow-hidden" style={card}>
              <div className="overflow-x-auto">
                <table className="w-full text-xs" data-pump-rows="">
                  <thead>
                    <tr style={{ color: 'var(--muted-foreground)' }}>
                      <th className="p-2 text-left">Day</th>
                      <th className="p-2 text-left">Shift</th>
                      <th className="p-2 text-left">Nozzle</th>
                      <th className="p-2 text-left">Held by</th>
                      <th className="p-2 text-right">Manual, start to end</th>
                      <th className="p-2 text-right">Electronic, start to end</th>
                      <th className="p-2 text-right">Litres (manual)</th>
                      <th className="p-2 text-right"><Term k="divergence">Gap</Term></th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((r, i) => (
                      <tr key={`${r.shiftId}-${r.nozzleCode}-${i}`} className="border-t" style={{ borderColor: 'var(--border)' }}
                          {...rowOpen(() => router.push(`/shift-closure/reports?shift=${r.shiftId}`), `Open the ${r.shiftLabel.toLowerCase()} shift of ${r.businessDate}`)}>
                        <td className="p-2 font-mono-nums">{r.businessDate}</td>
                        <td className="p-2">{r.shiftLabel.charAt(0) + r.shiftLabel.slice(1).toLowerCase()}</td>
                        <td className="p-2">{r.nozzleCode} {r.productCode}</td>
                        <td className="p-2">{r.attendantName}</td>
                        <td className="p-2 text-right font-mono-nums">{L(r.openingManual, 2)} to {L(r.closingManual, 2)}</td>
                        <td className="p-2 text-right font-mono-nums">{L(r.openingElectronic, 2)} to {L(r.closingElectronic, 2)}</td>
                        <td className="p-2 text-right font-mono-nums">{L(r.manualLitres, 2)}{r.rolledOver ? ' (meter rolled over)' : ''}</td>
                        <td className="p-2 text-right font-mono-nums" style={{ color: over(r) ? 'var(--danger)' : undefined }}
                            title={r.reason ? `Reason given: ${r.reason}` : undefined}>
                          {signed(r.divergenceLitres)}{over(r) && r.reason ? ' (explained)' : ''}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {more}
            </div>
          )}
        </>
      )}
    </div>
  );
}
