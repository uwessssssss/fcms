'use client';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { moneyIn } from '@/lib/currency';
import { businessToday } from '@/lib/dates';
import { litres } from '@/lib/format';
import { useCan } from '@/lib/useCan';
import { useSort } from '@/lib/useSort';
import { rowOpen } from '@/lib/rowOpen';
import { useToast } from '@/components/ui/Toast';
import { FormProblem } from '@/components/ui/Issues';
import DetailDrawer from '@/components/ui/DetailDrawer';
import Term from '@/components/ui/Term';
import type { GroupCompanyRow, GroupSummaryRow } from '@/types/api';

/**
 * The group view (1090): each company of the group -- one per country, each in
 * its own currency, for its own tax authority -- read together for a month.
 *
 * Every figure comes from the books of its company. It is converted into the
 * group's reporting currency at the rates head office enters for the month:
 * the AVERAGE rate for what happened in it (sales, margin, result), the
 * CLOSING rate for what was held at its end (cash, debtors, stock, payables).
 * A company whose currency has no rate for the month is shown in its own
 * currency, marked, and left out of the group total, which says so. Nothing
 * is converted at a guessed rate, and nothing becomes 0.
 */

const card = { backgroundColor: 'var(--card)', borderColor: 'var(--border)' };
const muted = { color: 'var(--muted-foreground)' };

type Flow = 'sales' | 'grossMargin' | 'netResult';
type Held = 'cashAndBank' | 'receivables' | 'fuelStock' | 'payables';
const FLOWS: [Flow, string][] = [['sales', 'Sales'], ['grossMargin', 'Gross margin'], ['netResult', 'Result for the month']];
const HELD: [Held, string][] = [['cashAndBank', 'Cash and bank'], ['receivables', 'Customers owe'], ['fuelStock', 'Fuel in stock'], ['payables', 'Owed to suppliers']];

/** Converted into the reporting currency, or null when the month has no rate. */
function conv(r: GroupCompanyRow, k: Flow | Held): number | null {
  const rate = (FLOWS.some(([f]) => f === k) ? r.averageRate : r.closingRate);
  return rate ? r[k] / rate : null;
}

function monthName(m: string): string {
  return new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

export default function GroupContent() {
  const can = useCan();
  const { showToast } = useToast();
  const [month, setMonth] = useState(() => businessToday().slice(0, 7));
  const [summary, setSummary] = useState<GroupSummaryRow | null | undefined>(undefined);
  const [rows, setRows] = useState<GroupCompanyRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [open, setOpen] = useState<GroupCompanyRow | null>(null);
  const [rates, setRates] = useState<Record<string, { average: string; closing: string }>>({});
  const [problem, setProblem] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setLoadError(null);
    try {
      const s = await api.get<GroupSummaryRow | null>('/api/group');
      setSummary(s);
      if (s) {
        const r = await api.get<GroupCompanyRow[]>(`/api/group/report?month=${month}-01`);
        setRows(r);
        const next: Record<string, { average: string; closing: string }> = {};
        for (const c of s.currencies) {
          const any = r.find((x) => x.currency === c);
          next[c] = { average: any?.averageRate ? String(any.averageRate) : '', closing: any?.closingRate ? String(any.closingRate) : '' };
        }
        setRates(next);
      } else {
        setRows([]);
      }
    } catch (e) {
      const err = e as ApiError;
      if (err.code === 'NOT_IN_A_GROUP') { setSummary(null); setRows([]); }
      else setLoadError(err.message);
    } finally {
      setLoading(false);
    }
  }, [month]);

  useEffect(() => { void load(); }, [load]);

  const rc = summary?.reportingCurrency ?? '';
  const sort = useSort(rows, {
    Company: (r) => r.company,
    Sales: (r) => conv(r, 'sales'),
    'Gross margin': (r) => conv(r, 'grossMargin'),
    'Result for the month': (r) => conv(r, 'netResult'),
    'Litres sold': (r) => r.litresSold,
    'Cash and bank': (r) => conv(r, 'cashAndBank'),
    'Customers owe': (r) => conv(r, 'receivables'),
    'Fuel in stock': (r) => conv(r, 'fuelStock'),
    'Owed to suppliers': (r) => conv(r, 'payables'),
  });

  const converted = rows.filter((r) => r.averageRate && r.closingRate);
  const unconverted = rows.filter((r) => !(r.averageRate && r.closingRate));
  const missing = useMemo(() => [...new Set(unconverted.map((r) => r.currency))], [unconverted]);
  const total = (k: Flow | Held) => converted.reduce((t, r) => t + (conv(r, k) ?? 0), 0);

  const saveRate = async (c: string) => {
    const a = Number(rates[c]?.average), cl = Number(rates[c]?.closing);
    if (!(a > 0) || !(cl > 0)) {
      setProblem((p) => ({ ...p, [c]: `Give both rates for ${c}, each above 0: how many ${c} make 1 ${rc}.` }));
      return;
    }
    setProblem((p) => ({ ...p, [c]: '' }));
    setSaving(c);
    try {
      await api.post('/api/group/rates', { currency: c, month: `${month}-01`, averageRate: a, closingRate: cl });
      showToast(`${c} rates for ${monthName(month)} saved`, 'success');
      await load();
    } catch (e) {
      setProblem((p) => ({ ...p, [c]: (e as ApiError).message }));
    } finally {
      setSaving(null);
    }
  };

  const cell = (r: GroupCompanyRow, k: Flow | Held) => {
    const v = conv(r, k);
    return v === null
      ? <span title="No rate for this month: shown in the company's own currency">{moneyIn(r[k], r.currency)} <span className="block text-[11px]" style={{ color: 'var(--warning)' }}>no rate</span></span>
      : moneyIn(v, rc);
  };

  return (
    <div className="p-4 md:p-6 space-y-4 max-w-7xl mx-auto" data-group-view>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-foreground">Group view</h1>
          <p className="text-sm" style={muted}>
            {summary
              ? <>{summary.groupName}: every company&apos;s books for the month, in {rc}.</>
              : 'Every company of the group, read together.'}
          </p>
        </div>
        <label className="text-xs" style={muted}>
          Month
          <input type="month" className="input-field text-sm block mt-1" value={month} max={businessToday().slice(0, 7)}
                 onChange={(e) => e.target.value && setMonth(e.target.value)} data-group-month />
        </label>
      </div>

      {loadError && (
        <div className="rounded-xl border p-4 text-sm" style={card} data-load-error>
          <p className="font-semibold" style={{ color: 'var(--destructive)' }}>Could not load the group</p>
          <p className="mt-1" style={muted}>{loadError}</p>
          <button type="button" className="btn-secondary mt-3 text-xs" onClick={() => void load()}>Try again</button>
        </div>
      )}

      {!loadError && summary === null && (
        <div className="rounded-xl border p-6 text-sm" style={card} data-group-none>
          <p className="font-semibold text-foreground">This company is not in a group</p>
          <p className="mt-1" style={muted}>
            A group reads companies in several countries together, each in its own currency. The platform administrator
            puts companies into a group on Companies; then this page shows them all.
          </p>
        </div>
      )}

      {!loadError && summary && (
        <>
          {missing.length > 0 && !loading && (
            <div className="rounded-xl border p-3 text-sm" data-group-missing-rates
                 style={{ borderColor: 'var(--warning)', background: 'color-mix(in srgb, var(--warning) 8%, transparent)' }}>
              No rate for {missing.join(', ')} in {monthName(month)}: {unconverted.map((r) => r.company).join(', ')} {unconverted.length === 1 ? 'is' : 'are'} shown
              in {unconverted.length === 1 ? 'its' : 'their'} own currency and left out of the group total.
              {can('group.rates') ? ' Enter the rates below.' : ' Head office enters them.'}
            </div>
          )}

          <div className="rounded-xl border overflow-x-auto" style={card}>
            <table className="w-full text-xs stack-sm" data-group-table>
              <thead>
                <tr style={muted}>
                  {['Company', 'Sales', 'Gross margin', 'Result for the month', 'Litres sold', 'Cash and bank', 'Customers owe', 'Fuel in stock', 'Owed to suppliers']
                    .map((h) => sort.th(h, `p-3 ${h === 'Company' ? 'text-left' : 'text-right'}`))}
                </tr>
              </thead>
              <tbody>
                {loading && rows.length === 0 && (
                  <tr><td colSpan={9} className="p-6 text-center" style={muted}>Loading the group…</td></tr>
                )}
                {sort.sorted.map((r) => (
                  <tr key={r.tenantId} className="border-t" style={{ borderColor: 'var(--border)' }} data-group-company={r.currency}
                      {...rowOpen(() => setOpen(r), `${r.company}: open its figures in ${r.currency}`)}>
                    <td className="p-3 text-foreground font-semibold" data-label="Company">
                      {r.company}
                      <span className="block font-normal" style={muted}>{r.country} · {r.currency}{r.isActive ? '' : ' · switched off'}</span>
                    </td>
                    {FLOWS.map(([k, l]) => <td key={k} className="p-3 text-right font-mono-nums whitespace-nowrap" data-label={l} data-value={k}>{cell(r, k)}</td>)}
                    <td className="p-3 text-right font-mono-nums whitespace-nowrap" data-label="Litres sold">{litres(r.litresSold, 0)}</td>
                    {HELD.map(([k, l]) => <td key={k} className="p-3 text-right font-mono-nums whitespace-nowrap" data-label={l} data-value={k}>{cell(r, k)}</td>)}
                  </tr>
                ))}
              </tbody>
              {rows.length > 0 && (
                <tfoot>
                  <tr className="border-t font-semibold text-foreground" style={{ borderColor: 'var(--border)' }} data-group-total>
                    <td className="p-3" data-label="Company">
                      Group total, {rc}
                      <span className="block font-normal" style={muted}>
                        {converted.length} of {rows.length} {rows.length === 1 ? 'company' : 'companies'}{unconverted.length ? ': no rate for the rest' : ''}
                      </span>
                    </td>
                    {FLOWS.map(([k, l]) => <td key={k} className="p-3 text-right font-mono-nums whitespace-nowrap" data-label={l} data-total={k}>{moneyIn(total(k), rc)}</td>)}
                    <td className="p-3 text-right font-mono-nums whitespace-nowrap" data-label="Litres sold">{litres(rows.reduce((t, r) => t + r.litresSold, 0), 0)}</td>
                    {HELD.map(([k, l]) => <td key={k} className="p-3 text-right font-mono-nums whitespace-nowrap" data-label={l} data-total={k}>{moneyIn(total(k), rc)}</td>)}
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
          <p className="text-xs" style={muted}>
            Sales, margin and the result are converted at the <Term k="averageRate">average rate</Term>; what is held at the
            month&apos;s end at the <Term k="closingRate">closing rate</Term>. Open a company for its figures in its own currency.
          </p>

          {summary.currencies.length > 0 && (
            <div className="rounded-xl border p-4 space-y-3" style={card} data-group-rates>
              <div>
                <h2 className="text-sm font-semibold text-foreground">Exchange rates for {monthName(month)}</h2>
                <p className="text-xs mt-0.5" style={muted}>
                  How many of each currency make 1 {rc}, as the central bank quotes it.
                  {can('group.rates') ? '' : ' Head office enters them.'}
                </p>
              </div>
              {summary.currencies.map((c) => (
                <div key={c} className="grid gap-2 sm:grid-cols-[5rem_1fr_1fr_auto] sm:items-end" data-group-rate={c}>
                  <span className="text-sm font-semibold text-foreground">{c}</span>
                  <label className="text-xs" style={muted}>
                    <Term k="averageRate">Average</Term>: 1 {rc} =
                    <input className="input-field text-sm block mt-1 w-full" inputMode="decimal" disabled={!can('group.rates')}
                           value={rates[c]?.average ?? ''} placeholder={c}
                           onChange={(e) => setRates((p) => ({ ...p, [c]: { ...(p[c] ?? { average: '', closing: '' }), average: e.target.value } }))} />
                  </label>
                  <label className="text-xs" style={muted}>
                    <Term k="closingRate">Closing</Term>: 1 {rc} =
                    <input className="input-field text-sm block mt-1 w-full" inputMode="decimal" disabled={!can('group.rates')}
                           value={rates[c]?.closing ?? ''} placeholder={c}
                           onChange={(e) => setRates((p) => ({ ...p, [c]: { ...(p[c] ?? { average: '', closing: '' }), closing: e.target.value } }))} />
                  </label>
                  {can('group.rates') && (
                    <button type="button" className="btn-primary px-3 py-2 rounded-xl text-sm font-semibold" disabled={saving === c}
                            onClick={() => void saveRate(c)}>
                      {saving === c ? 'Saving…' : `Save ${c} rates`}
                    </button>
                  )}
                  <div className="sm:col-span-4"><FormProblem msg={problem[c]} /></div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {open && (
        <DetailDrawer
          title={open.company}
          subtitle={`${monthName(month)}, in ${open.currency}${open.isActive ? '' : ' (switched off)'}`}
          onClose={() => setOpen(null)}
          fields={[
            ...FLOWS.map(([k, l]) => [l, moneyIn(open[k], open.currency)] as [string, React.ReactNode]),
            ['Stock gains and losses', moneyIn(open.stockGainLoss, open.currency)],
            ['Litres sold', litres(open.litresSold, 0)],
            ...HELD.map(([k, l]) => [l, moneyIn(open[k], open.currency)] as [string, React.ReactNode]),
            ['Fuel in stock, litres', litres(open.fuelStockLitres, 0)],
            ['Average rate', open.averageRate ? `1 ${rc} = ${open.averageRate.toLocaleString('en-UG')} ${open.currency}` : 'None entered'],
            ['Closing rate', open.closingRate ? `1 ${rc} = ${open.closingRate.toLocaleString('en-UG')} ${open.currency}` : 'None entered'],
          ]}
        >
          <p className="text-xs" style={muted}>
            Each figure is from {open.company}&apos;s own books. Sales and the result for the month are the ledger&apos;s income and
            expense accounts; cash, debtors, stock and payables are its balances at the month&apos;s end.
          </p>
        </DetailDrawer>
      )}
    </div>
  );
}
