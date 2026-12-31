'use client';
import React from 'react';
import Link from 'next/link';
import DetailDrawer from '@/components/ui/DetailDrawer';
import Term from '@/components/ui/Term';
import { cur, moneyPlaces } from '@/lib/currency';
import { shiftLabelName } from '@/lib/shiftLabel';
import type { AttendantTenderRow, CashUpView, ShiftActivity, ShiftDetail } from '@/types/api';
import { dateTime, timeOnly } from '@/lib/format';
import ChannelCutoffs from '../../components/ChannelCutoffs';

/**
 * One shift, read whole: the same four parts the close works through --
 * meters, tanks, each attendant's cash -- then how it was paid and what
 * happened, in order. Each part links to where its consequences live: a
 * shortage to that attendant's shortages, an open shift back to its close.
 *
 * It was a pop-up with the litres but none of the money: no attendant's
 * statement, though the API returns every one.
 */

const fmt = (n: number, dec = 0) =>
  n.toLocaleString('en-UG', { minimumFractionDigits: dec, maximumFractionDigits: dec });
const money = (n: number) => `${cur()} ${fmt(n, moneyPlaces())}`;
const sum = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((t, x) => t + f(x), 0);

// What each state means to a manager, in their words.
const STATE: Record<string, string> = {
  OPEN: 'Open',
  COUNTING: 'Being counted',
  DECLARED: 'Closed, waiting for approval',
  APPROVED: 'Approved',
  POSTED: 'Posted to the books',
  VOID: 'Void: opened in error',
};

const SECTIONS = [
  ['sv-meters', 'Meters'],
  ['sv-tanks', 'Tanks'],
  ['sv-cash', 'Cash'],
  ['sv-paid', 'How it was paid'],
  ['sv-timeline', 'What happened'],
] as const;

/** An attendant's statement, from the meters to the cash in hand (730). */
function Statement({ c }: { c: CashUpView }) {
  const lines: [string, string][] = [
    ['Metered (manual)', `${fmt(c.meteredLitres, 1)} L`],
    ['less pump tests, own use, returned to tank', `-${fmt(c.testLitres + c.ownUseLitres + c.returnedLitres, 1)} L`],
    ['= litres sold', `${fmt(c.soldLitres, 1)} L`],
    ['Fuel sold', money(c.fuelValue)],
    ['+ shop sales', money(c.shopValue)],
    ['- mobile money', money(c.mobileMoney)],
    ['- card and vouchers', money(c.cardAndVouchers)],
    ['- credit sales', money(c.creditTotal)],
    ['- agreed prices', money(c.agreedPrices)],
    ['- discounts', money(c.discountTotal)],
    ['- dropped in the safe', money(c.cashDropped)],
    ...(c.rounding ? [[`- rounded to whole ${cur()}`, `${cur()} ${fmt(c.rounding, 2)}`] as [string, string]] : []),
    ['= cash expected', money(c.expectedCash)],
    ['cash handed in', money(c.cashAtClose)],
  ];
  return (
    <div className="text-xs space-y-0.5">
      {lines.map(([k, v]) => (
        <div key={k} className="flex justify-between gap-3" style={{ color: k.startsWith('=') ? 'var(--foreground)' : 'var(--muted-foreground)', fontWeight: k.startsWith('=') ? 600 : 400 }}>
          <span>{k}</span><span className="font-mono-nums whitespace-nowrap">{v}</span>
        </div>
      ))}
    </div>
  );
}

export default function ShiftView({
  id, site, detail, activity, tenders, onClose, error = null,
}: {
  id: string;
  site: string | null;
  detail: ShiftDetail | null;
  activity: ShiftActivity | null;
  tenders: AttendantTenderRow[];
  onClose: () => void;
  /** Why part of the shift could not be loaded; shown in place of "Loading...". */
  error?: string | null;
}) {
  const s = detail?.shift;
  const cashUps = detail?.cashUps ?? [];
  const tanks = detail?.tanks ?? [];
  // The shortages screen finds a person by employee number; the shift's
  // roster has it. A shop seller who held no nozzle is not on it, so their
  // shortage is reached from the shortages screen itself.
  const employeeNo = (staffId: string) => detail?.assignments.find((a) => a.attendantId === staffId)?.employeeNo ?? null;
  const tanksAllDipped = tanks.length > 0 && tanks.every((t) => t.varianceLitres !== null);
  const gainLoss = sum(tanks, (t) => t.varianceLitres ?? 0);
  const shortTotal = sum(cashUps, (c) => c.shortageRaised);
  const overTotal = sum(cashUps, (c) => c.overageRaised);
  const when = (iso: string | null | undefined) => (iso ? dateTime(iso) : null);
  const jump = (target: string) => document.getElementById(target)?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  const title = s ? `${shiftLabelName(s.label)} shift, ${s.businessDate.slice(0, 10)}` : 'The shift';
  const subtitle = [site, s ? STATE[s.state] ?? s.state.toLowerCase() : null].filter(Boolean).join(' · ');

  return (
    <DetailDrawer
      wide
      title={title}
      subtitle={subtitle || undefined}
      onClose={onClose}
      fields={s ? [
        ['Opened', `${s.openedByName}, ${when(s.openedAt)}`],
        ['Closed', s.closedAt ? when(s.closedAt) : 'Still open'],
        ['Litres sold', cashUps.length ? `${fmt(sum(cashUps, (c) => c.soldLitres), 1)} L` : null],
        ['Sales, fuel and shop', cashUps.length ? money(sum(cashUps, (c) => c.fuelValue + c.shopValue)) : null],
        ['Short, raised against attendants', cashUps.length ? (shortTotal > 0 ? money(shortTotal) : 'None') : null],
        ...(overTotal > 0 ? [['Over', money(overTotal)] as [string, React.ReactNode]] : []),
        ['Tank gain or loss', tanksAllDipped ? `${gainLoss > 0 ? '+' : ''}${fmt(gainLoss, 1)} L` : null],
        ['Matters open for a manager', s.openExceptions > 0 ? String(s.openExceptions) : 'None'],
      ] : []}
    >
      <div data-shift-view={id} className="space-y-5">
        {error && <p className="text-xs" style={{ color: 'var(--danger)' }} data-shift-view-error="">{error}</p>}
        {!detail && !error && <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>Loading...</p>}

        {/* What to do from here. */}
        {s && (
          <div className="flex flex-wrap gap-2">
            {(s.state === 'OPEN' || s.state === 'COUNTING') && (
              <Link href="/shift-closure" className="btn-primary px-3 py-2 rounded-lg text-sm font-medium">Continue closing this shift</Link>
            )}
            {shortTotal > 0 && (
              <Link href="/attendant-shorts" className="btn-secondary px-3 py-2 rounded-lg text-sm font-medium">Shortages</Link>
            )}
            <Link href="/losses" className="btn-secondary px-3 py-2 rounded-lg text-sm font-medium">Tank losses</Link>
            <Link href={`/expenses?from=${s.businessDate.slice(0, 10)}`} className="btn-secondary px-3 py-2 rounded-lg text-sm font-medium">Expenses that day</Link>
          </div>
        )}

        {/* The parts, in the order the close works through them. */}
        {detail && (
          <nav aria-label="Parts of this shift" className="flex gap-2 overflow-x-auto text-xs pb-1">
            {SECTIONS.map(([target, label]) => (
              <button key={target} type="button" onClick={() => jump(target)}
                className="flex-none px-3 py-1.5 rounded-full border transition-colors hover:bg-overlay/[0.04]"
                style={{ borderColor: 'var(--border)', color: 'var(--foreground)' }}>
                {label}
              </button>
            ))}
          </nav>
        )}

        {detail && detail.assignments.length > 0 && (
          <section id="sv-meters" className="overflow-x-auto scroll-mt-4" data-shift-meters="">
            <h3 className="text-sm font-semibold text-foreground mb-1">Meters: both read at open and close</h3>
            <table className="w-full text-xs">
              <thead><tr style={{ color: 'var(--muted-foreground)' }}>
                {['Nozzle', 'Attendant', 'Manual open', 'Manual close', 'Electronic open', 'Electronic close', 'Litres'].map((h) => (
                  <th key={h} className="text-left p-2">{h === 'Manual open' ? <Term k="manual">{h}</Term> : h === 'Electronic open' ? <Term k="electronic">{h}</Term> : h}</th>
                ))}
              </tr></thead>
              <tbody>
                {detail.assignments.map((a) => (
                  <tr key={a.id} className="border-t" style={{ borderColor: 'var(--border)' }}>
                    <td className="p-2 whitespace-nowrap">{a.pumpCode} · {a.nozzleCode} <span style={{ color: 'var(--muted-foreground)' }}>{a.productCode}</span></td>
                    <td className="p-2">{a.attendantName}</td>
                    <td className="p-2 font-mono-nums">{a.openingTotalizer?.toLocaleString() ?? '—'}</td>
                    <td className="p-2 font-mono-nums">{a.closingTotalizer?.toLocaleString() ?? '—'}</td>
                    <td className="p-2 font-mono-nums">{a.openingElectronic?.toLocaleString() ?? '—'}</td>
                    <td className="p-2 font-mono-nums">{a.closingElectronic?.toLocaleString() ?? '—'}</td>
                    <td className="p-2 font-mono-nums">{a.grossLitres === null ? '—' : `${a.grossLitres.toLocaleString()} L`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        {tanks.length > 0 && (
          <section id="sv-tanks" className="overflow-x-auto scroll-mt-4" data-shift-tanks="">
            <h3 className="text-sm font-semibold text-foreground mb-1">Tanks: dipped at open and close</h3>
            <table className="w-full text-xs">
              <thead><tr style={{ color: 'var(--muted-foreground)' }}>
                {['Tank', 'Fuel', 'Opening dip', 'Received', 'Closing dip', 'Book', 'Gain / loss'].map((h) => (
                  <th key={h} className="text-left p-2">{h === 'Closing dip' ? <Term k="dip">{h}</Term> : h === 'Book' ? <Term k="book">{h}</Term> : h === 'Gain / loss' ? <Term k="variance">{h}</Term> : h}</th>
                ))}
              </tr></thead>
              <tbody>
                {tanks.map((t) => (
                  <tr key={t.tankId} className="border-t" style={{ borderColor: 'var(--border)' }}>
                    <td className="p-2">
                      <Link href={`/inventory/tanks?tank=${t.tankId}`} className="font-semibold" style={{ color: 'var(--primary)' }}>{t.code}</Link>
                    </td>
                    <td className="p-2">{t.productCode}</td>
                    <td className="p-2 font-mono-nums">{t.openingLitres === null ? '—' : `${t.openingLitres.toLocaleString()} L`}</td>
                    <td className="p-2 font-mono-nums">{t.receivedLitres.toLocaleString()} L</td>
                    <td className="p-2 font-mono-nums">{t.actualLitres === null ? '—' : `${t.actualLitres.toLocaleString()} L`}</td>
                    <td className="p-2 font-mono-nums">{t.bookLitres.toLocaleString()} L</td>
                    <td className="p-2 font-mono-nums" style={{ color: (t.varianceLitres ?? 0) < 0 ? 'var(--danger)' : undefined }}>
                      {t.varianceLitres === null ? '—' : `${t.varianceLitres > 0 ? '+' : ''}${t.varianceLitres.toLocaleString()} L`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        {/* Each attendant's cash: the statement the close made. */}
        {detail && (
          <section id="sv-cash" className="scroll-mt-4" data-shift-cash="">
            <h3 className="text-sm font-semibold text-foreground mb-2">Cash from each attendant</h3>
            {cashUps.length === 0 ? (
              <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
                {s && (s.state === 'OPEN' || s.state === 'COUNTING')
                  ? 'Nobody has been cashed up yet: that happens when the shift closes.'
                  : 'No cash-ups were recorded for this shift.'}
              </p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {cashUps.map((c) => {
                  const no = employeeNo(c.staffId);
                  const verdict = c.shortageRaised > 0 ? `Short ${money(c.shortageRaised)}` : c.overageRaised > 0 ? `Over ${money(c.overageRaised)}` : 'Balanced';
                  const tone = c.shortageRaised > 0 ? 'var(--danger)' : c.overageRaised > 0 ? 'var(--warning)' : 'var(--success)';
                  return (
                    <div key={c.cashUpId} data-statement={c.staffId} className="rounded-lg border p-3 space-y-2" style={{ borderColor: c.shortageRaised > 0 ? 'var(--danger)' : 'var(--border)' }}>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-foreground">{c.fullName}</span>
                        <span className="text-xs font-semibold" style={{ color: tone }}>{verdict}</span>
                      </div>
                      <Statement c={c} />
                      {c.shortageRaised > 0 && no && (
                        <Link href={`/attendant-shorts?attendant=${encodeURIComponent(no)}`} className="text-xs font-semibold inline-block" style={{ color: 'var(--primary)' }}>
                          {c.fullName.split(' ')[0]}&apos;s shortages
                        </Link>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {tenders.length > 0 && (
          <section id="sv-paid" className="overflow-x-auto scroll-mt-4">
            <h3 className="text-sm font-semibold text-foreground mb-1">How it was paid</h3>
            <table className="w-full text-xs">
              <thead>
                <tr style={{ color: 'var(--muted-foreground)' }}>
                  {['Attendant', 'How', 'Channel', 'Till', `Amount (${cur()})`, 'Reference'].map((h) => (
                    <th key={h} className={h.startsWith('Amount') ? 'text-right p-2' : 'text-left p-2'}>{h}</th>
                  ))}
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
          </section>
        )}

        {/* (1320) Where the shift ends on each statement, and the one before. */}
        <section id="sv-cutoffs" className="scroll-mt-4">
          <ChannelCutoffs shiftId={id} editable={detail?.shift.state === 'OPEN' || detail?.shift.state === 'COUNTING'} />
        </section>

        {activity && (
          <section id="sv-timeline" className="space-y-1 scroll-mt-4">
            <h3 className="text-sm font-semibold text-foreground mb-1">What happened, in order</h3>
            <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
              {activity.pumpTests} pump test{activity.pumpTests === 1 ? '' : 's'} ({fmt(activity.pumpTestLitres, 1)} L) ·
              {' '}{activity.ownUseDraws} own-use draw{activity.ownUseDraws === 1 ? '' : 's'} ({fmt(activity.ownUseLitres, 1)} L) ·
              {' '}{activity.creditSales} credit sale{activity.creditSales === 1 ? '' : 's'} ({money(activity.creditValue)}) ·
              {' '}{activity.drySales} shop sale{activity.drySales === 1 ? '' : 's'} ({money(activity.dryValue)}) ·
              {' '}{activity.handovers} handover{activity.handovers === 1 ? '' : 's'}
            </p>
            {activity.items.length === 0 ? (
              <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>Nothing was recorded during the shift beyond its sales.</p>
            ) : (
              <ol className="space-y-1 pt-1">
                {activity.items.map((it, i) => (
                  <li key={i} className="text-xs flex gap-2" style={{ color: 'var(--muted-foreground)' }}>
                    <span className="text-foreground font-mono-nums shrink-0">{timeOnly(it.at)}</span>
                    <span>
                      {it.kind.charAt(0) + it.kind.slice(1).toLowerCase().replace(/_/g, ' ')} · {it.description}
                      {it.litres !== null ? ` · ${fmt(it.litres, 1)} L` : ''}
                      {it.amount !== null ? ` · ${money(it.amount)}` : ''} · {it.recordedBy}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </section>
        )}
      </div>
    </DetailDrawer>
  );
}
