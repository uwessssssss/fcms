'use client';
import Term from '@/components/ui/Term';
import { useSort } from '@/lib/useSort';
import { useQueryParam } from '@/lib/useQueryParam';
import { cur, moneyPlaces } from '@/lib/currency';
import { rowOpen } from '@/lib/rowOpen';
import { api } from '@/lib/api';
import { downloadCsv } from '@/lib/csv';
import type { AttendantTenderRow, GradeFigure, ShiftActivity, ShiftDetail, ShiftReportRow } from '@/types/api';
import { localDate } from '@/lib/dates';
import { shiftLabelName } from '@/lib/shiftLabel';
import React, { useState, useCallback, useEffect } from 'react';
import Link from 'next/link';
import Icon from '@/components/ui/AppIcon';
import { useToast } from '@/components/ui/Toast';

// ─── Types ────────────────────────────────────────────────────────────────────

interface ShiftRecord {
  id: string;
  date: string;
  shift: string;   // Day, Mid or Night (570)
  attendant: string;   // who opened the shift (not an attendant: a supervisor)
  site: string;
  elecSales: number;
  dipConsumed: number;
  gainLoss: number;
  gainLossValue: number;
  /** fuel + shop: everything the attendants were charged for */
  totalSales: number;
  cashSales: number;
  /** mobile money, card and vouchers */
  electronic: number;
  credit: number;
  discounts: number;
  /** credit sold at an agreed price: pump value less what the customer owes */
  agreed: number;
  short: number;
  over: number;
  status: 'closed' | 'pending' | 'flagged';
  /** Each fuel on its own: litres, value and its tanks' gain or loss. */
  grades: GradeFigure[];
}

// ─── Mock Data ────────────────────────────────────────────────────────────────

// Served by the statements registry: GET /api/statements/shift-log
//
// This screen's content is a statement the server already produces --
// same query, same columns, same totals, already validated against the
// schema. Wiring it here rather than adding a fifth endpoint that would
// drift from the statement showing the same figures.
/**
 * A closed shift, as this report shows it -- built from the shift's own
 * detail, not invented.
 *
 * This screen had NO data source at all: an empty array that nothing filled,
 * so "Shift Reports" in the sidebar has always been blank. It now reads the
 * last fortnight's shifts and each one's cash-ups and tank reconciliation.
 *
 * DERIVED, EXACTLY: dip-consumed is litres metered minus the tank variance,
 * because variance = dip - book and book = opening + received - metered.
 *
 * NOT SPLIT: the server records electronic tenders per attendant as one
 * figure. Mobile money carries all of it and card reads 0 -- splitting them
 * per shift would need the tender lines, which this report does not fetch.
 */
function toShiftRecord(r: ShiftReportRow): ShiftRecord {
  const state = r.state.toUpperCase();
  return {
    id: r.id,
    date: r.businessDate,
    shift: shiftLabelName(r.label),
    attendant: r.openedByName,
    site: r.siteName,
    elecSales: r.salesLitres,
    dipConsumed: r.salesLitres - r.varianceLitres,
    gainLoss: r.varianceLitres,
    gainLossValue: r.varianceValue,
    totalSales: r.salesValue + r.shopValue,
    cashSales: r.cashDeclared,
    electronic: r.electronicDeclared,
    credit: r.creditTotal,
    discounts: r.discountTotal,
    agreed: r.priceAgreementTotal,
    short: r.shortageRaised,
    over: r.overageRaised,
    status: r.openExceptions > 0 ? 'flagged' : state === 'DECLARED' ? 'pending' : 'closed',
    grades: r.grades ?? [],
  };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function fmt(n: number, dec = 2) {
  return n.toLocaleString('en-UG', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}
function fmtUgx(n: number) { return `${cur()} ` + fmt(n, 2); }
function fmtL(n: number) { return fmt(n, 1) + ' L'; }
/** To the tenth shown: a loss of 0.04 L reads 0.0 L, not a red "-0.0 L". Display only. */
function tenth(n: number) { const v = Math.round(n * 10) / 10; return v === 0 ? 0 : v; }
function signedL(n: number) { const v = tenth(n); return `${v > 0 ? '+' : ''}${fmt(v, 1)} L`; }

const statusConfig = {
  closed: { label: 'Closed', color: 'var(--success)', bg: 'color-mix(in srgb, var(--success) 10%, transparent)', icon: 'CheckCircleIcon' },
  pending: { label: 'Pending', color: 'var(--primary)', bg: 'color-mix(in srgb, var(--primary) 10%, transparent)', icon: 'ClockIcon' },
  flagged: { label: 'Flagged', color: 'var(--danger)', bg: 'color-mix(in srgb, var(--danger) 10%, transparent)', icon: 'FlagIcon' },
} as const;

// ─── Main Component ───────────────────────────────────────────────────────────

export default function ShiftReportsContent() {
  const [shiftRecords, setShiftRecords] = useState<ShiftRecord[]>([]);
  const [loadingShifts, setLoadingShifts] = useState(true);
  const [shiftsError, setShiftsError] = useState<string | null>(null);
  // A shift, opened: what happened during it and who handed in what.
  const [detailFor, setDetailFor] = useState<string | null>(null);
  // An alert or a link names a shift: open it straight away.
  const askedFor = useQueryParam('shift');
  useEffect(() => { if (askedFor) setDetailFor(askedFor); }, [askedFor]);
  const [activity, setActivity] = useState<ShiftActivity | null>(null);
  const [tenders, setTenders] = useState<AttendantTenderRow[]>([]);
  // The shift's tanks and meters: why its stock gained or lost.
  const [detail, setDetail] = useState<ShiftDetail | null>(null);
  useEffect(() => {
    if (!detailFor) return;
    setActivity(null);
    setTenders([]);
    setDetail(null);
    void Promise.all([
      api.get<ShiftActivity>(`/api/shifts/${detailFor}/activity`),
      api.get<AttendantTenderRow[]>(`/api/shifts/${detailFor}/tenders`),
    ]).then(([x, t]) => { setActivity(x); setTenders(t); }).catch(() => undefined);
    void api.get<ShiftDetail>(`/api/shifts/${detailFor}`).then(setDetail).catch(() => undefined);
  }, [detailFor]);
  // Esc closes the shift, as every opened record does.
  useEffect(() => {
    if (!detailFor) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setDetailFor(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [detailFor]);
  // A chart's day opens that day's shifts.
  const askedDate = useQueryParam('date');
  const [onlyDate, setOnlyDate] = useState<string | null>(null);
  useEffect(() => { if (askedDate) setOnlyDate(askedDate); }, [askedDate]);
  // One fuel, shift by shift: a fuel bar on the dashboard asks for it.
  const askedGrade = useQueryParam('grade');
  const [grade, setGrade] = useState<string>('all');
  useEffect(() => { if (askedGrade) setGrade(askedGrade); }, [askedGrade]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // ONE request. This fetched the list, then every shift's full detail
        // separately -- forty requests for a fortnight, each one a round trip
        // on a forecourt's connection.
        // Back as far as a chart's day asks, at least a fortnight.
        const back = askedDate ? Math.ceil((Date.now() - new Date(askedDate + 'T00:00:00').getTime()) / 86400000) + 2 : 14;
        const rows = await api.get<ShiftReportRow[]>(`/api/shifts/report?days=${Math.min(Math.max(14, back), 92)}`);
        if (!cancelled) setShiftRecords(rows.map(toShiftRecord));
      } catch (e) {
        // Said, not swallowed: an empty report reads as "no shifts", which
        // is a different claim from "could not load them".
        if (!cancelled) setShiftsError((e as Error).message);
      } finally {
        if (!cancelled) setLoadingShifts(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [askedDate]);

  const [activeReport, setActiveReport] = useState<'summary' | 'gainloss' | 'sales' | 'variances' | 'statement'>('summary');
  const [selectedShift, setSelectedShift] = useState<string>('all');
  const [exporting, setExporting] = useState(false);
  const { showToast } = useToast();

  const filtered = (selectedShift === 'all' ? shiftRecords : shiftRecords.filter((r) => r.shift.toLowerCase() === selectedShift))
    .filter((r) => !onlyDate || r.date.slice(0, 10) === onlyDate);
  const grades = Array.from(new Set(shiftRecords.flatMap((r) => r.grades.map((g) => g.code)))).sort();
  // The chosen fuel's part of each shift. Money other than its sales value is
  // the whole shift's and cannot be split by fuel, so it is not shown here.
  const gradeRows = grade === 'all' ? [] : filtered
    .map((r) => ({ r, g: r.grades.find((x) => x.code === grade) }))
    .filter((x): x is { r: ShiftRecord; g: GradeFigure } => !!x.g);
  const gradeTotal = gradeRows.reduce((a, { g }) => ({ litres: a.litres + g.litres, value: a.value + g.value, variance: a.variance + g.varianceLitres }),
    { litres: 0, value: 0, variance: 0 });
  // One order for every tab: the same shifts, sorted by whichever column was chosen.
  const sort = useSort(filtered, {
    Status: (r) => r.status, Date: (r) => r.date, Site: (r) => r.site, Shift: (r) => r.shift, 'Opened by': (r) => r.attendant,
    'Metered sales': (r) => r.elecSales, 'Dip consumed': (r) => r.dipConsumed, 'Gain/Loss': (r) => r.gainLoss,
    'Sales (fuel + shop)': (r) => r.totalSales, Short: (r) => r.short, Cash: (r) => r.cashSales, Electronic: (r) => r.electronic,
    Credit: (r) => r.credit, 'Discounts & agreed prices': (r) => r.discounts + r.agreed, 'Short / over': (r) => r.short - r.over,
    'Meter/Dip Var (L)': (r) => r.gainLoss, [`Cash Short (${cur()})`]: (r) => r.short, [`Discounts (${cur()})`]: (r) => r.discounts,
  });

  const totals = filtered.reduce((acc, r) => ({
    elecSales: acc.elecSales + r.elecSales,
    dipConsumed: acc.dipConsumed + r.dipConsumed,
    gainLoss: acc.gainLoss + r.gainLoss,
    gainLossValue: acc.gainLossValue + r.gainLossValue,
    totalSales: acc.totalSales + r.totalSales,
    cashSales: acc.cashSales + r.cashSales,
    electronic: acc.electronic + r.electronic,
    credit: acc.credit + r.credit,
    discounts: acc.discounts + r.discounts,
    agreed: acc.agreed + r.agreed,
    short: acc.short + r.short,
    over: acc.over + r.over,
  }), { elecSales: 0, dipConsumed: 0, gainLoss: 0, gainLossValue: 0, totalSales: 0, cashSales: 0, electronic: 0, credit: 0, discounts: 0, agreed: 0, short: 0, over: 0 });

  // What the takings must add up to. Every shift's cash-ups balance to the
  // shilling in the database; a row here that does not is a display fault.
  const unexplained = (r: typeof totals) =>
    r.totalSales - (r.cashSales + r.electronic + r.credit + r.discounts + r.agreed + r.short - r.over);

  const handleExport = useCallback(() => {
    setExporting(true);
    setTimeout(() => {
      const headers = ['Date', 'Shift', 'Opened by', 'Site', 'Metered sales (L)', 'Dip Consumed (L)', 'Gain/Loss (L)', `Gain/Loss at cost (${cur()})`, `Sales, fuel + shop (${cur()})`, `Cash (${cur()})`, `Electronic (${cur()})`, `Credit (${cur()})`, `Discounts (${cur()})`, `Agreed prices (${cur()})`, `Short (${cur()})`, `Over (${cur()})`, 'Status'];
      const rows = filtered.map((r) => [r.date, r.shift, r.attendant, r.site, r.elecSales, r.dipConsumed, r.gainLoss, r.gainLossValue, r.totalSales, r.cashSales, r.electronic, r.credit, r.discounts, r.agreed, r.short, r.over, r.status]);
      // Quoted cells: a location like "Kiboga town, Hoima Rd" shifted every
      // column after it when cells were joined with bare commas. (W7)
      downloadCsv(`shift-closure-report-${localDate()}.csv`, headers.map(String), rows);
      setExporting(false);
      showToast('Shift closure report exported successfully', 'success');
    }, 800);
  }, [filtered, showToast]);

  const reportTabs = [
    { key: 'summary', label: 'Shift summary', icon: 'TableCellsIcon' },
    { key: 'gainloss', label: 'Gain / loss', icon: 'ArrowTrendingUpIcon' },
    { key: 'sales', label: 'Sales & payments', icon: 'CreditCardIcon' },
    { key: 'variances', label: 'Variances', icon: 'AdjustmentsHorizontalIcon' },
    { key: 'statement', label: 'Statement', icon: 'DocumentTextIcon' },
  ] as const;


  if (shiftsError) {
    return (
      <div className="max-w-md mx-auto mt-16 text-center">
        <p className="text-sm font-semibold" style={{ color: 'var(--destructive)' }}>Could not load shifts</p>
        <p className="text-sm mt-2" style={{ color: 'var(--muted-foreground)' }}>{shiftsError}</p>
      </div>
    );
  }

  if (loadingShifts) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-6 fade-in">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Link href="/shift-closure" className="text-sm hover:underline" style={{ color: 'var(--muted-foreground)' }}>Shift closure</Link>
            <Icon name="ChevronRightIcon" size={14} style={{ color: 'var(--muted-foreground)' } as React.CSSProperties} />
            <span className="text-sm font-medium text-foreground">Reports</span>
          </div>
          <h1 className="text-2xl font-bold text-foreground">Shift closure reports</h1>
          <p className="text-sm mt-1" style={{ color: 'var(--muted-foreground)' }}>
            Full statements, gain/loss analysis, variances and payment breakdowns
          </p>
        </div>
        <button
          onClick={handleExport}
          disabled={exporting}
          className="btn-primary flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors disabled:opacity-60">
          {exporting ? (
            <><svg className="animate-spin w-4 h-4" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" /></svg>Exporting…</>
          ) : (
            <><Icon name="ArrowDownTrayIcon" size={16} />Export CSV</>
          )}
        </button>
      </div>

      {/* KPI Summary */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        {[
          { label: 'Total shifts', value: String(filtered.length), icon: 'ClipboardDocumentListIcon', color: 'var(--primary)' },
          { label: 'Total sales', value: fmtUgx(totals.totalSales), icon: 'BanknotesIcon', color: 'var(--success)' },
          { label: 'Due after discounts', value: fmtUgx(totals.totalSales - totals.discounts - totals.agreed), icon: 'ReceiptPercentIcon', color: 'var(--info)' },
          { label: 'Gain/loss, listed shifts', value: fmtL(Math.abs(totals.gainLoss)), icon: totals.gainLoss >= 0 ? 'ArrowTrendingUpIcon' : 'ArrowTrendingDownIcon', color: tenth(totals.gainLoss) >= 0 ? 'var(--success)' : 'var(--danger)', suffix: totals.gainLoss >= 0 ? 'gain' : 'loss' },
          { label: 'Total shorts', value: fmtUgx(totals.short), icon: 'ExclamationTriangleIcon', color: totals.short > 0 ? 'var(--danger)' : 'var(--success)' },
        ].map((card) => (
          <div key={card.label} className="rounded-xl p-4 border" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
            <div className="flex items-center gap-2 mb-2">
              <div className="w-7 h-7 rounded-lg flex items-center justify-center" style={{ backgroundColor: `color-mix(in srgb, ${card.color} 13%, transparent)` }}>
                <Icon name={card.icon as Parameters<typeof Icon>[0]['name']} size={14} style={{ color: card.color } as React.CSSProperties} />
              </div>
              <span className="text-xs font-medium" style={{ color: 'var(--muted-foreground)' }}>{card.label}</span>
            </div>
            <div className="flex items-end gap-1.5">
              <p className="text-lg font-bold font-mono-nums text-foreground">{card.value}</p>
              {card.suffix && <span className="text-xs font-bold mb-0.5" style={{ color: card.color }}>{card.suffix}</span>}
            </div>
          </div>
        ))}
      </div>

      {/* Filters + Tabs */}
      <div className="flex flex-wrap items-center gap-3">
        {/* Labelled at every width; scrolls sideways on a phone. (D3) */}
        <div className="flex gap-1 p-1 rounded-xl overflow-x-auto max-w-full" style={{ backgroundColor: 'var(--muted)', border: '1px solid var(--border)' }}>
          {reportTabs.map((tab) => (
            <button
              key={tab.key}
              onClick={() => setActiveReport(tab.key)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all whitespace-nowrap flex-none"
              style={{
                backgroundColor: activeReport === tab.key ? 'var(--card)' : 'transparent',
                color: activeReport === tab.key ? 'var(--primary)' : 'var(--muted-foreground)',
                boxShadow: activeReport === tab.key ? '0 1px 3px rgba(0,0,0,0.1)' : 'none',
              }}
            >
              <Icon name={tab.icon as Parameters<typeof Icon>[0]['name']} size={13} />
              <span>{tab.label}</span>
            </button>
          ))}
        </div>
        <div className="relative ml-auto">
          <select
            value={selectedShift}
            onChange={(e) => setSelectedShift(e.target.value)}
            className="input-field py-1.5 px-3 text-xs appearance-none cursor-pointer pr-7"
          >
            <option value="all">All shifts</option>
            <option value="day">Day</option>
            <option value="mid">Mid</option>
            <option value="night">Night</option>
          </select>
          <Icon name="ChevronDownIcon" size={12} className="absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: 'var(--muted-foreground)' } as React.CSSProperties} />
        </div>
        {grades.length > 1 && (
          <div className="relative">
            <select value={grade} onChange={(e) => setGrade(e.target.value)} aria-label="Fuel"
                    className="input-field py-1.5 px-3 text-xs appearance-none cursor-pointer pr-7" data-grade-select="">
              <option value="all">All fuels</option>
              {grades.map((c) => <option key={c} value={c}>{c} only</option>)}
            </select>
            <Icon name="ChevronDownIcon" size={12} className="absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: 'var(--muted-foreground)' } as React.CSSProperties} />
          </div>
        )}
      </div>
      {onlyDate && (
        <div className="inline-flex items-center gap-2 text-xs px-3 py-1.5 rounded-lg" data-only-date={onlyDate}
             style={{ background: 'var(--muted)', color: 'var(--foreground)' }}>
          Showing {onlyDate}
          <button onClick={() => setOnlyDate(null)} className="font-semibold" style={{ color: 'var(--primary)' }}>Show every day</button>
        </div>
      )}

      {grade !== 'all' && (
        <div className="rounded-xl border overflow-hidden" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }} data-grade-table={grade}>
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b" style={{ borderColor: 'var(--border)' }}>
            <h2 className="text-sm font-semibold text-foreground">{grade}, shift by shift</h2>
            <button onClick={() => setGrade('all')} className="text-xs font-semibold" style={{ color: 'var(--primary)' }}>Show all fuels</button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr style={{ color: 'var(--muted-foreground)' }}>
                  {['Date', 'Shift', 'Site', 'Litres sold', `Value (${cur()})`].map((h) => <th key={h} className="px-4 py-2 text-left text-xs font-semibold">{h}</th>)}
                  <th className="px-4 py-2 text-left text-xs font-semibold"><Term k="variance">Tank gain / loss</Term></th>
                </tr>
              </thead>
              <tbody>
                {gradeRows.map(({ r, g }) => (
                  <tr key={r.id} className="border-t" style={{ borderColor: 'var(--border)' }} {...rowOpen(() => setDetailFor(r.id), `Open the ${r.shift} shift of ${r.date}`)}>
                    <td className="px-4 py-2 text-xs font-mono-nums">{r.date}</td>
                    <td className="px-4 py-2 text-xs">{r.shift}</td>
                    <td className="px-4 py-2 text-xs">{r.site}</td>
                    <td className="px-4 py-2 text-xs font-mono-nums">{fmtL(g.litres)}</td>
                    <td className="px-4 py-2 text-xs font-mono-nums">{fmt(g.value, moneyPlaces())}</td>
                    <td className="px-4 py-2 text-xs font-mono-nums" style={{ color: tenth(g.varianceLitres) < 0 ? 'var(--danger)' : undefined }}>
                      {signedL(g.varianceLitres)}
                    </td>
                  </tr>
                ))}
                {gradeRows.length === 0 && (
                  <tr><td colSpan={6} className="px-4 py-6 text-center text-xs" style={{ color: 'var(--muted-foreground)' }}>
                    No shift in this view sold or dipped {grade}. Choose another day or show all fuels.
                  </td></tr>
                )}
              </tbody>
              {gradeRows.length > 0 && (
                <tfoot>
                  <tr className="border-t font-semibold" style={{ borderColor: 'var(--border)' }}>
                    <td className="px-4 py-2 text-xs" colSpan={3}>Total, {gradeRows.length} shift{gradeRows.length === 1 ? '' : 's'}</td>
                    <td className="px-4 py-2 text-xs font-mono-nums">{fmtL(gradeTotal.litres)}</td>
                    <td className="px-4 py-2 text-xs font-mono-nums">{fmt(gradeTotal.value, moneyPlaces())}</td>
                    <td className="px-4 py-2 text-xs font-mono-nums" style={{ color: tenth(gradeTotal.variance) < 0 ? 'var(--danger)' : undefined }}>
                      {signedL(gradeTotal.variance)}
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
          <p className="px-4 py-2 text-xs border-t" style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}>
            Cash, credit and shorts belong to the whole shift, not to one fuel: the reports below cover all fuels.
          </p>
        </div>
      )}

      {/* Report: Shift Summary */}
      {activeReport === 'summary' && (
        <div className="rounded-xl border overflow-hidden" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border)', backgroundColor: 'var(--muted)' }}>
                  {['Status', 'Date', 'Shift', 'Opened by', 'Metered sales', 'Dip consumed', 'Gain/Loss', 'Sales (fuel + shop)', 'Short'].map((h) => sort.th(h, "px-4 py-3 text-left text-xs font-semibold", { color: 'var(--muted-foreground)' }))}
                </tr>
              </thead>
              <tbody>
                {filtered.length === 0 && (
                  <tr><td colSpan={9} className="px-4 py-6 text-xs text-center" style={{ color: 'var(--muted-foreground)' }}>No closed shifts in the last 14 days.</td></tr>
                )}
                {sort.sorted.map((r, i) => {
                  const sc = statusConfig[r.status] ?? { ...Object.values(statusConfig)[0], label: String(r.status) };   // unknown value: neutral, not a crash
                  return (
                    <tr key={r.id} onClick={() => setDetailFor(r.id)} title="Open this shift" style={{ cursor: 'pointer', borderBottom: i < filtered.length - 1 ? '1px solid var(--border)' : 'none' }} className="hover:bg-muted/30 transition-colors">
                      <td className="px-4 py-3">
                        <span className="inline-flex items-center gap-1.5 px-2 py-1 rounded-full text-xs font-semibold" style={{ backgroundColor: sc.bg, color: sc.color }}>
                          <Icon name={sc.icon as Parameters<typeof Icon>[0]['name']} size={11} />
                          {sc.label}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-xs text-foreground whitespace-nowrap">{r.date}</td>
                      <td className="px-4 py-3">
                        <span className="text-xs font-medium px-2 py-0.5 rounded" style={{ backgroundColor: 'var(--muted)', color: 'var(--foreground)' }}>{r.shift}</span>
                      </td>
                      <td className="px-4 py-3 text-xs text-foreground">{r.attendant}</td>
                      <td className="px-4 py-3 font-mono-nums text-xs text-foreground">{fmtL(r.elecSales)}</td>
                      <td className="px-4 py-3 font-mono-nums text-xs text-foreground">{fmtL(r.dipConsumed)}</td>
                      <td className="px-4 py-3">
                        <span className="text-xs font-bold font-mono-nums px-2 py-0.5 rounded-full" style={{ backgroundColor: tenth(r.gainLoss) >= 0 ? 'color-mix(in srgb, var(--success) 10%, transparent)' : 'color-mix(in srgb, var(--danger) 10%, transparent)', color: tenth(r.gainLoss) >= 0 ? 'var(--success)' : 'var(--danger)' }}>
                          {signedL(r.gainLoss)}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono-nums text-xs font-semibold text-foreground">{fmtUgx(r.totalSales)}</td>
                      <td className="px-4 py-3">
                        {r.short > 0 ? (
                          <span className="text-xs font-bold font-mono-nums" style={{ color: 'var(--danger)' }}>-{fmtUgx(r.short)}</span>
                        ) : (
                          <span className="text-xs" style={{ color: 'var(--success)' }}>—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr style={{ borderTop: '2px solid var(--border)', backgroundColor: 'var(--muted)' }}>
                  <td colSpan={4} className="px-4 py-3 text-xs font-bold text-foreground">Totals ({filtered.length} shifts)</td>
                  <td className="px-4 py-3 font-mono-nums text-xs font-bold" style={{ color: 'var(--primary)' }}>{fmtL(totals.elecSales)}</td>
                  <td className="px-4 py-3 font-mono-nums text-xs font-bold" style={{ color: 'var(--primary)' }}>{fmtL(totals.dipConsumed)}</td>
                  <td className="px-4 py-3">
                    <span className="text-xs font-bold font-mono-nums px-2 py-0.5 rounded-full" style={{ backgroundColor: tenth(totals.gainLoss) >= 0 ? 'color-mix(in srgb, var(--success) 10%, transparent)' : 'color-mix(in srgb, var(--danger) 10%, transparent)', color: tenth(totals.gainLoss) >= 0 ? 'var(--success)' : 'var(--danger)' }}>
                      {signedL(totals.gainLoss)}
                    </span>
                  </td>
                  <td className="px-4 py-3 font-mono-nums text-sm font-bold" style={{ color: 'var(--success)' }}>{fmtUgx(totals.totalSales)}</td>
                  <td className="px-4 py-3 font-mono-nums text-sm font-bold" style={{ color: 'var(--danger)' }}>{totals.short > 0 ? `-${fmtUgx(totals.short)}` : '—'}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}

      {/* Report: Gain/Loss */}
      {activeReport === 'gainloss' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="rounded-xl border overflow-hidden" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
            <div className="px-5 py-4 border-b flex items-center gap-2" style={{ borderColor: 'var(--border)' }}>
              <Icon name="ArrowTrendingUpIcon" size={16} style={{ color: 'var(--primary)' } as React.CSSProperties} />
              <h3 className="text-sm font-semibold text-foreground">Daily Gain / Loss per Shift</h3>
            </div>
            <div className="p-5 space-y-3">
              {filtered.map((r) => (
                <div key={r.id} className="flex items-center gap-3">
                  <div className="w-24 shrink-0">
                    <p className="text-xs font-medium text-foreground">{r.shift}</p>
                    <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>{r.date}</p>
                  </div>
                  <div className="flex-1 h-2 rounded-full" style={{ backgroundColor: 'var(--muted)' }}>
                    <div
                      className="h-2 rounded-full"
                      style={{
                        width: `${Math.min(Math.abs(r.gainLoss) / 5 * 100, 100)}%`,
                        backgroundColor: tenth(r.gainLoss) >= 0 ? 'var(--success)' : 'var(--danger)',
                      }}
                    />
                  </div>
                  <span className="text-xs font-bold font-mono-nums w-16 text-right" style={{ color: tenth(r.gainLoss) >= 0 ? 'var(--success)' : 'var(--danger)' }}>
                    {signedL(r.gainLoss)}
                  </span>
                </div>
              ))}
              <div className="pt-3 border-t flex items-center justify-between" style={{ borderColor: 'var(--border)' }}>
                <span className="text-xs font-bold text-foreground">Cumulative</span>
                <span className="text-sm font-bold font-mono-nums" style={{ color: tenth(totals.gainLoss) >= 0 ? 'var(--success)' : 'var(--danger)' }}>
                  {signedL(totals.gainLoss)}
                </span>
              </div>
            </div>
          </div>

          <div className="rounded-xl border overflow-hidden" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
            <div className="px-5 py-4 border-b flex items-center gap-2" style={{ borderColor: 'var(--border)' }}>
              <Icon name="ChartBarIcon" size={16} style={{ color: 'var(--primary)' } as React.CSSProperties} />
              <h3 className="text-sm font-semibold text-foreground">Gain/Loss Financial Impact</h3>
            </div>
            <div className="p-5 space-y-4">
              {[
                { label: 'Total Gain (L)', value: filtered.filter((r) => r.gainLoss > 0).reduce((s, r) => s + r.gainLoss, 0), unit: 'L', color: 'var(--success)' },
                { label: 'Total Loss (L)', value: Math.abs(filtered.filter((r) => r.gainLoss < 0).reduce((s, r) => s + r.gainLoss, 0)), unit: 'L', color: 'var(--danger)' },
                { label: 'Net Gain/Loss (L)', value: totals.gainLoss, unit: 'L', color: tenth(totals.gainLoss) >= 0 ? 'var(--success)' : 'var(--danger)' },
                // At each tank's average cost -- this was litres x 1.589, a made-up price
                { label: 'Net value at cost', value: totals.gainLossValue, unit: `${cur()} `, color: tenth(totals.gainLoss) >= 0 ? 'var(--success)' : 'var(--danger)' },
              ].map((item) => (
                <div key={item.label} className="flex items-center justify-between p-3 rounded-lg" style={{ backgroundColor: 'var(--muted)' }}>
                  <span className="text-xs font-medium text-foreground">{item.label}</span>
                  <span className="text-sm font-bold font-mono-nums" style={{ color: item.color }}>
                    {item.unit === `${cur()} ` ? fmtUgx(item.value) : `${item.value >= 0 ? '+' : ''}${fmt(item.value, 1)} L`}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Report: Sales & Payments */}
      {activeReport === 'sales' && (
        <div className="rounded-xl border overflow-hidden" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
          <div className="px-5 py-4 border-b flex items-center gap-2" style={{ borderColor: 'var(--border)' }}>
            <Icon name="CreditCardIcon" size={16} style={{ color: 'var(--primary)' } as React.CSSProperties} />
            <h3 className="text-sm font-semibold text-foreground">Sales & Payment Breakdown by Shift</h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border)', backgroundColor: 'var(--muted)' }}>
                  {['Date', 'Site', 'Shift', 'Sales (fuel + shop)', 'Cash', 'Electronic', 'Credit', 'Discounts & agreed prices', 'Short / over', 'Balances'].map((h) => sort.th(h, "px-4 py-3 text-left text-xs font-semibold", { color: 'var(--muted-foreground)' }))}
                </tr>
              </thead>
              <tbody>
                {sort.sorted.map((r, i) => (
                  <tr key={r.id} onClick={() => setDetailFor(r.id)} title="Open this shift" style={{ cursor: 'pointer', borderBottom: i < filtered.length - 1 ? '1px solid var(--border)' : 'none' }} className="hover:bg-muted/30 transition-colors">
                    <td className="px-4 py-3 text-xs text-foreground whitespace-nowrap">{r.date}</td>
                    <td className="px-4 py-3 text-xs text-foreground">{r.site}</td>
                    <td className="px-4 py-3"><span className="text-xs font-medium px-2 py-0.5 rounded" style={{ backgroundColor: 'var(--muted)', color: 'var(--foreground)' }}>{r.shift}</span></td>
                    <td className="px-4 py-3 font-mono-nums text-xs font-semibold text-foreground">{fmtUgx(r.totalSales)}</td>
                    <td className="px-4 py-3 font-mono-nums text-xs text-foreground">{fmtUgx(r.cashSales)}</td>
                    <td className="px-4 py-3 font-mono-nums text-xs text-foreground">{fmtUgx(r.electronic)}</td>
                    <td className="px-4 py-3 font-mono-nums text-xs text-foreground">{fmtUgx(r.credit)}</td>
                    <td className="px-4 py-3 font-mono-nums text-xs text-foreground">{fmtUgx(r.discounts + r.agreed)}</td>
                    <td className="px-4 py-3 font-mono-nums text-xs" style={{ color: r.short > 0 ? 'var(--danger)' : r.over > 0 ? 'var(--success)' : 'var(--muted-foreground)' }}>
                      {r.short > 0 ? `-${fmtUgx(r.short)}` : r.over > 0 ? `+${fmtUgx(r.over)}` : '—'}</td>
                    <td className="px-4 py-3 text-xs font-bold" data-balances={Math.abs(unexplained(r)) < 0.005 ? 'yes' : 'no'}
                        style={{ color: Math.abs(unexplained(r)) < 0.005 ? 'var(--success)' : 'var(--danger)' }}>
                      {Math.abs(unexplained(r)) < 0.005 ? '✓' : `off ${fmtUgx(unexplained(r))}`}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr style={{ borderTop: '2px solid var(--border)', backgroundColor: 'var(--muted)' }}>
                  <td colSpan={3} className="px-4 py-3 text-xs font-bold text-foreground">Totals</td>
                  <td className="px-4 py-3 font-mono-nums text-sm font-bold text-foreground">{fmtUgx(totals.totalSales)}</td>
                  <td className="px-4 py-3 font-mono-nums text-xs font-bold text-foreground">{fmtUgx(totals.cashSales)}</td>
                  <td className="px-4 py-3 font-mono-nums text-xs font-bold text-foreground">{fmtUgx(totals.electronic)}</td>
                  <td className="px-4 py-3 font-mono-nums text-xs font-bold text-foreground">{fmtUgx(totals.credit)}</td>
                  <td className="px-4 py-3 font-mono-nums text-xs font-bold text-foreground">{fmtUgx(totals.discounts + totals.agreed)}</td>
                  <td className="px-4 py-3 font-mono-nums text-xs font-bold" style={{ color: 'var(--danger)' }}>-{fmtUgx(totals.short)}{totals.over > 0 ? ` / +${fmtUgx(totals.over)}` : ''}</td>
                  <td className="px-4 py-3 text-xs font-bold" style={{ color: Math.abs(unexplained(totals)) < 0.005 ? 'var(--success)' : 'var(--danger)' }}>
                    {Math.abs(unexplained(totals)) < 0.005 ? '✓' : `off ${fmtUgx(unexplained(totals))}`}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}

      {/* Report: Variances */}
      {activeReport === 'variances' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {[
              { label: 'Meter vs Dip Variance', value: totals.gainLoss, unit: 'L', desc: 'Electronic meter sales vs tank dip consumed', icon: 'BeakerIcon' },
              { label: 'Total cash shorts', value: -totals.short, unit: `${cur()} `, desc: 'Expected vs actual cash collected', icon: 'ExclamationTriangleIcon' },
              { label: 'Discount variance', value: totals.discounts, unit: `${cur()} `, desc: 'Total discounts applied this period', icon: 'TagIcon' },
            ].map((v) => (
              <div key={v.label} className="rounded-xl border p-5" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
                <div className="flex items-center gap-2 mb-3">
                  <Icon name={v.icon as Parameters<typeof Icon>[0]['name']} size={16} style={{ color: 'var(--primary)' } as React.CSSProperties} />
                  <p className="text-xs font-semibold text-foreground">{v.label}</p>
                </div>
                <p className="text-2xl font-bold font-mono-nums" style={{ color: v.value >= 0 ? 'var(--success)' : 'var(--danger)' }}>
                  {v.value >= 0 ? '+' : ''}{v.unit === `${cur()} ` ? fmtUgx(v.value) : fmt(v.value, 1) + ' L'}
                </p>
                <p className="text-xs mt-1" style={{ color: 'var(--muted-foreground)' }}>{v.desc}</p>
              </div>
            ))}
          </div>

          <div className="rounded-xl border overflow-hidden" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
            <div className="px-5 py-4 border-b flex items-center gap-2" style={{ borderColor: 'var(--border)' }}>
              <Icon name="AdjustmentsHorizontalIcon" size={16} style={{ color: 'var(--primary)' } as React.CSSProperties} />
              <h3 className="text-sm font-semibold text-foreground">Variance Detail per Shift</h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border)', backgroundColor: 'var(--muted)' }}>
                    {['Date', 'Shift', 'Opened by', 'Meter/Dip Var (L)', `Cash Short (${cur()})`, `Discounts (${cur()})`, 'Status'].map((h) => sort.th(h, "px-4 py-3 text-left text-xs font-semibold", { color: 'var(--muted-foreground)' }))}
                  </tr>
                </thead>
                <tbody>
                  {sort.sorted.map((r, i) => {
                    const sc = statusConfig[r.status] ?? { ...Object.values(statusConfig)[0], label: String(r.status) };   // unknown value: neutral, not a crash
                    return (
                      <tr key={r.id} onClick={() => setDetailFor(r.id)} title="Open this shift" style={{ cursor: 'pointer', borderBottom: i < filtered.length - 1 ? '1px solid var(--border)' : 'none' }} className="hover:bg-muted/30 transition-colors">
                        <td className="px-4 py-3 text-xs text-foreground whitespace-nowrap">{r.date}</td>
                        <td className="px-4 py-3"><span className="text-xs font-medium px-2 py-0.5 rounded" style={{ backgroundColor: 'var(--muted)', color: 'var(--foreground)' }}>{r.shift}</span></td>
                        <td className="px-4 py-3 text-xs text-foreground">{r.attendant}</td>
                        <td className="px-4 py-3">
                          <span className="text-xs font-bold font-mono-nums px-2 py-0.5 rounded-full" style={{ backgroundColor: tenth(r.gainLoss) >= 0 ? 'color-mix(in srgb, var(--success) 10%, transparent)' : 'color-mix(in srgb, var(--danger) 10%, transparent)', color: tenth(r.gainLoss) >= 0 ? 'var(--success)' : 'var(--danger)' }}>
                            {signedL(r.gainLoss)}
                          </span>
                        </td>
                        <td className="px-4 py-3 font-mono-nums text-xs" style={{ color: r.short > 0 ? 'var(--danger)' : 'var(--success)' }}>
                          {r.short > 0 ? `-${fmtUgx(r.short)}` : '—'}
                        </td>
                        <td className="px-4 py-3 font-mono-nums text-xs" style={{ color: 'var(--danger)' }}>-{fmtUgx(r.discounts)}</td>
                        <td className="px-4 py-3">
                          <span className="inline-flex items-center gap-1.5 px-2 py-1 rounded-full text-xs font-semibold" style={{ backgroundColor: sc.bg, color: sc.color }}>
                            <Icon name={sc.icon as Parameters<typeof Icon>[0]['name']} size={11} />
                            {sc.label}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Report: Statement */}
      {activeReport === 'statement' && (
        <div className="rounded-xl border overflow-hidden" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
          <div className="px-5 py-4 border-b flex items-center justify-between" style={{ borderColor: 'var(--border)' }}>
            <div className="flex items-center gap-2">
              <Icon name="DocumentTextIcon" size={16} style={{ color: 'var(--primary)' } as React.CSSProperties} />
              <h3 className="text-sm font-semibold text-foreground">Shift closure statement</h3>
            </div>
            <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>{filtered.length} shift(s)</span>
          </div>
          <div className="p-6 space-y-6 max-w-2xl">
            {/* Sales summary */}
            <div>
              <p className="text-xs font-bold mb-3" style={{ color: 'var(--muted-foreground)' }}>Sales summary</p>
              <div className="space-y-2">
                {[
                  { label: 'Gross sales', value: totals.totalSales, bold: false },
                  { label: 'Less: Discounts', value: -totals.discounts, bold: false, color: 'var(--danger)' },
                  { label: 'Net sales', value: totals.totalSales - totals.discounts, bold: true },
                ].map((row) => (
                  <div key={row.label} className="flex items-center justify-between py-1.5" style={{ borderBottom: '1px dashed var(--border)' }}>
                    <span className={`text-sm ${row.bold ? 'font-bold' : ''} text-foreground`}>{row.label}</span>
                    <span className={`text-sm font-mono-nums ${row.bold ? 'font-bold' : ''}`} style={{ color: row.color ?? 'var(--foreground)' }}>
                      {row.value < 0 ? `-${fmtUgx(Math.abs(row.value))}` : fmtUgx(row.value)}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Payment reconciliation */}
            <div>
              <p className="text-xs font-bold mb-3" style={{ color: 'var(--muted-foreground)' }}>Payment reconciliation</p>
              <div className="space-y-2">
                {[
                  // Sales, then how they were settled, to the shilling. "Net collected"
                  // took shortages off money already collected -- a shortage is what
                  // was NOT handed in, so it was counted twice.
                  { label: 'Sales (fuel + shop)', value: totals.totalSales, bold: true },
                  { label: 'Physical cash (incl. drops)', value: totals.cashSales },
                  { label: 'Mobile money, card, vouchers', value: totals.electronic },
                  { label: 'Credit accounts', value: totals.credit },
                  { label: 'Discounts and agreed prices', value: totals.discounts + totals.agreed },
                  { label: 'Shortages, owed by attendants', value: totals.short, color: 'var(--danger)' },
                  { label: 'Less: handed in over', value: -totals.over },
                  { label: 'Unexplained', value: unexplained(totals), bold: true, color: Math.abs(unexplained(totals)) < 0.005 ? 'var(--success)' : 'var(--danger)' },
                ].map((row) => (
                  <div key={row.label} className="flex items-center justify-between py-1.5" style={{ borderBottom: '1px dashed var(--border)' }}>
                    <span className={`text-sm ${row.bold ? 'font-bold' : ''} text-foreground`}>{row.label}</span>
                    <span className={`text-sm font-mono-nums ${row.bold ? 'font-bold' : ''}`} style={{ color: row.color ?? 'var(--foreground)' }}>
                      {row.value < 0 ? `-${fmtUgx(Math.abs(row.value))}` : fmtUgx(row.value)}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Fuel reconciliation */}
            <div>
              <p className="text-xs font-bold mb-3" style={{ color: 'var(--muted-foreground)' }}>Fuel reconciliation</p>
              <div className="space-y-2">
                {[
                  { label: 'Metered sales', value: totals.elecSales, unit: 'L' },
                  { label: 'Dip consumed', value: totals.dipConsumed, unit: 'L' },
                  { label: 'Net Gain / Loss', value: totals.gainLoss, unit: 'L', bold: true, color: tenth(totals.gainLoss) >= 0 ? 'var(--success)' : 'var(--danger)' },
                  { label: 'Value at average cost', value: totals.gainLossValue, unit: `${cur()} `, color: tenth(totals.gainLoss) >= 0 ? 'var(--success)' : 'var(--danger)' },
                ].map((row) => (
                  <div key={row.label} className="flex items-center justify-between py-1.5" style={{ borderBottom: '1px dashed var(--border)' }}>
                    <span className={`text-sm ${row.bold ? 'font-bold' : ''} text-foreground`}>{row.label}</span>
                    <span className={`text-sm font-mono-nums ${row.bold ? 'font-bold' : ''}`} style={{ color: row.color ?? 'var(--foreground)' }}>
                      {row.unit === `${cur()} `
                        ? (row.value >= 0 ? '+' : '') + fmtUgx(row.value)
                        : (row.value >= 0 ? '+' : '') + fmt(row.value, 1) + ' L'}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="pt-4 border-t" style={{ borderColor: 'var(--border)' }}>
              <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
                Generated: {new Date().toLocaleDateString('en-UG', { day: '2-digit', month: 'short', year: 'numeric' })} · Forecourt Management System
              </p>
            </div>
          </div>
        </div>
      )}
      {detailFor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'rgba(0,0,0,0.6)' }}
             onClick={() => setDetailFor(null)}>
          <div className="w-full max-w-3xl max-h-[85vh] overflow-y-auto rounded-2xl border p-5 space-y-4"
               style={{ background: 'var(--card)', borderColor: 'var(--border)' }} onClick={(e) => e.stopPropagation()}>
            <h2 className="text-base font-semibold text-foreground">The shift, opened</h2>
            {(() => { const r = shiftRecords.find((x) => x.id === detailFor); return r ? (
              <p className="text-sm text-foreground -mt-3">{r.shift} shift, {r.date.slice(0, 10)}, {r.site}</p>) : null; })()}
            {!activity && <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>Loading...</p>}
            {activity && (
              <>
                <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
                  {activity.pumpTests} pump test(s), {activity.pumpTestLitres.toLocaleString()} L ·
                  {' '}{activity.ownUseDraws} own-use draw(s), {activity.ownUseLitres.toLocaleString()} L ·
                  {' '}{activity.creditSales} credit sale(s), {cur()} {activity.creditValue.toLocaleString()} ·
                  {' '}{activity.drySales} shop sale(s), {cur()} {activity.dryValue.toLocaleString()} ·
                  {' '}{activity.handovers} handover(s)
                </p>
              </>
            )}
            {detail && detail.tanks.length > 0 && (
              <div className="overflow-x-auto" data-shift-tanks="">
                <h3 className="text-sm font-semibold text-foreground mb-1">Tanks: dipped at open and close</h3>
                <table className="w-full text-xs">
                  <thead><tr style={{ color: 'var(--muted-foreground)' }}>
                    {['Tank', 'Fuel', 'Opening dip', 'Received', 'Closing dip', 'Book', 'Gain / loss'].map((h) => <th key={h} className="text-left p-2">{h === 'Closing dip' ? <Term k="dip">{h}</Term> : h === 'Book' ? <Term k="book">{h}</Term> : h === 'Gain / loss' ? <Term k="variance">{h}</Term> : h}</th>)}
                  </tr></thead>
                  <tbody>
                    {detail.tanks.map((t) => (
                      <tr key={t.tankId} className="border-t" style={{ borderColor: 'var(--border)' }}>
                        <td className="p-2">{t.code}</td>
                        <td className="p-2">{t.productCode}</td>
                        <td className="p-2 font-mono-nums">{t.openingLitres === null ? '\u2014' : `${t.openingLitres.toLocaleString()} L`}</td>
                        <td className="p-2 font-mono-nums">{t.receivedLitres.toLocaleString()} L</td>
                        <td className="p-2 font-mono-nums">{t.actualLitres === null ? '\u2014' : `${t.actualLitres.toLocaleString()} L`}</td>
                        <td className="p-2 font-mono-nums">{t.bookLitres.toLocaleString()} L</td>
                        <td className="p-2 font-mono-nums" style={{ color: (t.varianceLitres ?? 0) < 0 ? 'var(--danger)' : undefined }}>
                          {t.varianceLitres === null ? '\u2014' : `${t.varianceLitres > 0 ? '+' : ''}${t.varianceLitres.toLocaleString()} L`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {detail && detail.assignments.length > 0 && (
              <div className="overflow-x-auto" data-shift-meters="">
                <h3 className="text-sm font-semibold text-foreground mb-1">Meters: both read at open and close</h3>
                <table className="w-full text-xs">
                  <thead><tr style={{ color: 'var(--muted-foreground)' }}>
                    {['Nozzle', 'Attendant', 'Manual open', 'Manual close', 'Electronic open', 'Electronic close', 'Litres'].map((h) => <th key={h} className="text-left p-2">{h === 'Manual open' ? <Term k="manual">{h}</Term> : h === 'Electronic open' ? <Term k="electronic">{h}</Term> : h}</th>)}
                  </tr></thead>
                  <tbody>
                    {detail.assignments.map((a) => (
                      <tr key={a.id} className="border-t" style={{ borderColor: 'var(--border)' }}>
                        <td className="p-2">{a.nozzleCode}</td>
                        <td className="p-2">{a.attendantName}</td>
                        <td className="p-2 font-mono-nums">{a.openingTotalizer?.toLocaleString() ?? '\u2014'}</td>
                        <td className="p-2 font-mono-nums">{a.closingTotalizer?.toLocaleString() ?? '\u2014'}</td>
                        <td className="p-2 font-mono-nums">{a.openingElectronic?.toLocaleString() ?? '\u2014'}</td>
                        <td className="p-2 font-mono-nums">{a.closingElectronic?.toLocaleString() ?? '\u2014'}</td>
                        <td className="p-2 font-mono-nums">{a.grossLitres === null ? '\u2014' : `${a.grossLitres.toLocaleString()} L`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {tenders.length > 0 && (
              <div className="overflow-x-auto">
                <h3 className="text-sm font-semibold text-foreground mb-1">How it was paid</h3>
                <table className="w-full text-xs">
                  <thead>
                    <tr style={{ color: 'var(--muted-foreground)' }}>
                      {['Attendant', 'How', 'Channel', 'Till', `Amount (${cur()})`, 'Reference'].map((h) => <th key={h} className={h.startsWith('Amount') ? 'text-right p-2' : 'text-left p-2'}>{h}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {tenders.map((t, i) => (
                      <tr key={i} className="border-t" style={{ borderColor: 'var(--border)' }}>
                        <td className="p-2">{t.attendantName}</td>
                        <td className="p-2">{t.settlement.toLowerCase().replace('_', ' ')}</td>
                        <td className="p-2">{t.channelName ?? ''}</td>
                        <td className="p-2">{t.tillNumber ?? ''}</td>
                        <td className="p-2 text-right font-mono-nums">{fmt(t.amount, moneyPlaces())}</td>
                        <td className="p-2">{t.reference ?? ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {activity && activity.items.length > 0 && (
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-foreground mb-1">What happened, in order</h3>
                  {activity.items.map((it, i) => (
                    <p key={i} className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
                      <span className="text-foreground">{new Date(it.at).toLocaleTimeString()}</span> · {it.kind.toLowerCase().replace(/_/g, ' ')}
                      {' '}· {it.description}{it.litres !== null ? ` · ${it.litres.toLocaleString()} L` : ''}
                      {it.amount !== null ? ` · ${cur()} ${it.amount.toLocaleString()}` : ''} · {it.recordedBy}
                    </p>
                  ))}
              </div>
            )}
            <button onClick={() => setDetailFor(null)} className="px-3 py-2 rounded-xl text-sm"
                    style={{ background: 'var(--muted)', color: 'var(--foreground)' }}>Close</button>
          </div>
        </div>
      )}
    </div>
  );
}
