'use client';
import DryCustody from '@/app/shift-operations/components/DryCustody';
import ChannelCutoffs from './ChannelCutoffs';
import Term from '@/components/ui/Term';
import EscapeCloses from '@/components/ui/EscapeCloses';
import { rowOpen } from '@/lib/rowOpen';
import { cur, moneyPlaces } from '@/lib/currency';
import { api, ApiError } from '@/lib/api';
import type {
  CashDropList,
  AssignmentView,
  ChannelRef,
  CloseResult,
  ClosureContext,
  DrySaleView,
  PendingPriceView,
  PreviewResult,
  PriceBreakResult,
  ReturnToTankRow,
  ShiftDetail,
  ShiftSummary,
  TankView,
} from '@/types/api';
import { businessToday } from '@/lib/dates';
import { shiftLabelName } from '@/lib/shiftLabel';
import PartialLoadNotice from '@/components/ui/PartialLoadNotice';
import { Checker, errorCount, fieldStyle, hasErrors } from '@/lib/checks';
import { IssueSummary } from '@/components/ui/Issues';
import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import ShiftJourney from '@/components/ShiftJourney';
import Link from 'next/link';
import Icon from '@/components/ui/AppIcon';
import { useToast } from '@/components/ui/Toast';
import { useAuth } from '@/context/AuthContext';
import { dateTime } from '@/lib/format';

// ─── Types ────────────────────────────────────────────────────────────────────
interface Nozzle {
  id: string;
  nozzleNo: number;
  grade: string;
  gradeColor: string;
  tankId: string;
  openElec: number;
  closeElec: number;
  openManual: number;
  closeManual: number;
  /** Why the two meters differ by more than 1 L (730): sends the close to the manager flagged. */
  meterReason?: string;
  /** The nozzle itself. `id` is the ASSIGNMENT -- what the close is keyed by. */
  nozzleId?: string;
  /**
   * Who holds it, per NOZZLE. The pump-level attendant is a display
   * convenience; the server lets two attendants share a pump, and a cash-up
   * is raised against whoever held each nozzle.
   */
  attendantId?: string;
  attendantName?: string;
}

interface Pump {
  id: string;
  pumpNo: number;
  label: string;
  attendantId: string;
  nozzles: Nozzle[];
}

interface Tank {
  id: string;
  label: string;
  grade: string;
  gradeColor: string;
  capacity: number;
  openingDip: number;
  /** null until dipped. 0 is a real reading -- an empty tank. */
  closingDip: number | null;
  deliveries: number;
}

interface Attendant {
  id: string;
  name: string;
  badge: string;
}

// ─── Initial Data ─────────────────────────────────────────────────────────────


/**
 * Pumps start empty and are filled from the equipment list on load -- the
 * same source the pump-setup screen reads, so a pump added there appears here.
 */
const INIT_PUMPS: Pump[] = [];


// FUEL_PRICES (a hardcoded price table) was here. Prices now come from the shift, via fn_shift_price.

function fmt(n: number, dec = 0) { return n.toLocaleString('en-UG', { minimumFractionDigits: dec, maximumFractionDigits: dec }); }
function fmtUGX(n: number) { return `${cur()} ` + fmt(n, moneyPlaces()); }

// ─── Main Component ───────────────────────────────────────────────────────────
/** The colour of a grade's pump handle -- the same everywhere in the app. */
const GRADE_COLOUR: Record<string, string> = {
  PMS: 'var(--primary)',
  AGO: 'var(--warning)',
  IK: 'var(--info-light)',
  LPG: 'var(--status-maintenance)',
};

/**
 * The open shift's assignments, as the screen's pumps.
 *
 * `nozzle.id` is the ASSIGNMENT id, because that is what the close is keyed by:
 * one nozzle can be held by two attendants across a handover, and each holding
 * is its own meter event. The nozzle's own id is kept alongside, because a
 * return to tank is recorded against the nozzle.
 *
 * Both OPENING readings come from the server (730): each carried from the
 * nozzle's last close. The two heads' absolute values legitimately differ --
 * only their litres compare, and they must agree to within 1 L.
 */
function toClosurePumps(asg: AssignmentView[], shiftTanks: TankView[]): Pump[] {
  const tankFor = (product: string) =>
    shiftTanks.find((t) => t.productCode === product)?.tankId ?? '';
  const byPump = new Map<string, AssignmentView[]>();
  for (const a of asg.filter((x) => x.state === 'ACTIVE')) {
    byPump.set(a.pumpCode, [...(byPump.get(a.pumpCode) ?? []), a]);
  }
  return Array.from(byPump.entries()).map(([code, list], i) => ({
    id: code,
    pumpNo: Number(code.replace(/\D/g, '')) || i + 1,
    label: code,
    attendantId: list[0]?.attendantId ?? '',
    nozzles: list.map((a, j) => ({
      id: a.id,
      nozzleId: a.nozzleId,
      attendantId: a.attendantId,
      attendantName: a.attendantName,
      nozzleNo: Number(a.nozzleCode.replace(/\D/g, '')) || j + 1,
      grade: a.productCode,
      gradeColor: GRADE_COLOUR[a.productCode] ?? 'var(--muted-foreground)',
      tankId: tankFor(a.productCode),
      openElec: a.openingElectronic ?? 0,
      closeElec: 0,
      openManual: a.openingTotalizer ?? 0,
      closeManual: 0,
    })),
  }));
}

/** The shift's tanks: opening is the dip taken at open (the book only if none was taken),
 *  deliveries are what was received into the tank during the shift. */
function toShiftTank(t: TankView): Tank {
  return {
    id: t.tankId,
    label: `${t.code} \u2013 ${t.productCode}`,
    grade: t.productCode,
    gradeColor: GRADE_COLOUR[t.productCode] ?? 'var(--muted-foreground)',
    capacity: t.nominalLitres,
    openingDip: t.openingLitres ?? t.bookLitres,
    closingDip: t.actualLitres ?? null,
    deliveries: t.receivedLitres ?? 0,
  };
}

// The work of closing a shift, in the order it is done. The other two are
// reference: who held what, and where discounts and expenses are kept.
type StepKey = 'meters' | 'dippings' | 'sales' | 'gainloss' | 'attendants' | 'expenses';
const MAIN_STEPS: { key: StepKey; label: string }[] = [
  { key: 'meters', label: 'Meter readings' },
  { key: 'dippings', label: 'Tank dips' },
  { key: 'sales', label: 'Cash from attendants' },
  { key: 'gainloss', label: 'Check and close' },
];
const MORE_STEPS: { key: StepKey; label: string }[] = [
  { key: 'attendants', label: 'Who held each nozzle' },
  { key: 'expenses', label: 'Discounts and expenses' },
];

export default function ShiftClosureContent() {
  const [partial, setPartial] = useState<string[]>([]);
  const { isSiteManager, assignedSite } = useAuth();
  const [activeTab, setActiveTab] = useState<StepKey>('meters');
  // Where the steps start: going to a step scrolls them back into view, so a
  // supervisor at the bottom of a long meter table sees what changed.
  const stepsRef = useRef<HTMLElement | null>(null);
  const goStep = (k: StepKey) => {
    setActiveTab(k);
    stepsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const [shiftDate, setShiftDate] = useState(businessToday());
  // The open shift's own label (DAY / NIGHT). This was a Morning / Afternoon /
  // Night picker that loaded nothing -- the screen always closes the current
  // shift -- but it, the date picker and the site picker headed the PRINTED
  // closure sheet, so a sheet could name the wrong shift, day and site. (W6)
  const [shiftLabelCode, setShiftLabelCode] = useState('');
  const [pumps, setPumps] = useState<Pump[]>(INIT_PUMPS);
  const [tanks, setTanks] = useState<Tank[]>([]);
  const [attendants, setAttendants] = useState<Attendant[]>([]);

  // ── THE OPEN SHIFT ──
  //
  // Loaded from /api/shifts/current, not the equipment list. Equipment cannot
  // know a nozzle's OPENING reading or who holds it this shift; the open
  // shift's assignments carry both, plus the assignment id the close is keyed
  // by. The previous version set the pumps from nothing at all, so the meter
  // table on this screen was permanently empty.
  const [shiftId, setShiftId] = useState<string | null>(null);
  const [loadingShift, setLoadingShift] = useState(true);
  const [shiftError, setShiftError] = useState<string | null>(null);
  const [prices, setPrices] = useState<Record<string, number>>({});
  const [returns, setReturns] = useState<ReturnToTankRow[]>([]);
  const [channels, setChannels] = useState<ChannelRef[]>([]);

  const loadClosure = useCallback(async (id: string) => {
    const ctx = await api.get<ClosureContext>(`/api/v1/shifts/${id}/closure`);
    setPrices(Object.fromEntries(ctx.prices.map((x) => [x.productCode, x.unitPrice])));
    setReturns(ctx.returns);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // TWO calls, on purpose. /current returns a SUMMARY -- id, date, label
        // -- and 204 when nothing is open. The assignments and tanks come from
        // /{id}. An earlier draft read the summary as if it were the detail,
        // checked for a `.shift` field a summary does not have, and would have
        // reported "no shift is open" on every shift that was.
        const current = await api.get<ShiftSummary | undefined>('/api/shifts/current');
        if (cancelled) return;
        if (!current) {
          setShiftError('NO_OPEN_SHIFT');
          return;
        }
        const detail = await api.get<ShiftDetail>(`/api/shifts/${current.id}`);
        if (cancelled) return;
        setShiftId(detail.shift.id);
        setMeterTol(detail.meterToleranceLitres ?? 1);
        setShiftDate(current.businessDate.slice(0, 10));
        setShiftLabelCode(current.label);
        setPumps(toClosurePumps(detail.assignments, detail.tanks));
        setTanks(detail.tanks.map(toShiftTank));
        const seen = new Map<string, Attendant>();
        for (const a of detail.assignments) {
          if (!seen.has(a.attendantId)) {
            seen.set(a.attendantId, { id: a.attendantId, name: a.attendantName, badge: a.employeeNo });
          }
        }
        // Shop sellers too. The database refuses a close that leaves out anyone
        // who SOLD (migration 360) -- and a shop hand who never held a nozzle
        // is not in the assignments, so without this the close was refused
        // naming someone this screen offered no way to cash up.
        const [chs, shop, , drops] = await Promise.all([
          api.get<ChannelRef[]>('/api/setup/payment-channels'),
          api.get<DrySaleView[]>(`/api/dry-stock/shifts/${detail.shift.id}/sales`).catch(() => { setPartial((x) => (x.includes('shop sellers to cash up') ? x : [...x, 'shop sellers to cash up'])); return [] as DrySaleView[]; }),
          loadClosure(detail.shift.id),
          // (580) what each attendant already dropped in the safe
          api.get<CashDropList>(`/api/shifts/${detail.shift.id}/cash-drops`).catch(() => { setPartial((x) => (x.includes('cash drops') ? x : [...x, 'cash drops'])); return null; }),
        ]);
        if (!cancelled) setDropList(drops);
        // Someone who dropped cash has takings to account for, even with no
        // nozzle or shop sale left on the screen -- the close refuses without them.
        for (const d of drops?.drops ?? []) {
          if (!d.voidedAt && !seen.has(d.attendantId)) seen.set(d.attendantId, { id: d.attendantId, name: d.attendant, badge: '' });
        }
        for (const d of shop) {
          if (!seen.has(d.sellerId)) seen.set(d.sellerId, { id: d.sellerId, name: d.sellerName, badge: '' });
        }
        setAttendants(Array.from(seen.values()));
        if (!cancelled) setChannels(chs);
      } catch (e) {
        const err = e as ApiError;
        if (!cancelled) setShiftError(err.status === 404 ? 'NO_OPEN_SHIFT' : err.message);
      } finally {
        if (!cancelled) setLoadingShift(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadClosure]);
  // ── CASH-UP, PER ATTENDANT ──
  //
  // These were six constants -- cash 1,250,000, MTN 680,000, Airtel 320,000,
  // Visa 950,000, credit 480,000, counted 1,200,000 -- with no input attached,
  // so every shift declared 3.68 million shillings nobody took, and the
  // "cash short" check compared two fixed numbers and always passed.
  //
  // They are PER ATTENDANT now because the server's are: a shortage is raised
  // against a named person, and a shift-wide total cannot say who is short.
  type Declared = { cash: number; tenders: Record<string, number>; shortageReason: string };
  const [declared, setDeclared] = useState<Record<string, Declared>>({});
  const [dropList, setDropList] = useState<CashDropList | null>(null);
  const decl = (id: string): Declared => declared[id] ?? { cash: 0, tenders: {}, shortageReason: '' };
  const setDecl = (id: string, patch: Partial<Declared>) =>
    setDeclared((prev) => ({ ...prev, [id]: { ...decl(id), ...patch } }));

  const sumTender = (match: RegExp) =>
    Object.values(declared).reduce(
      (t, d) =>
        t +
        Object.entries(d.tenders)
          .filter(([code]) => match.test(code))
          .reduce((a, [, v]) => a + (v || 0), 0),
      0,
    );

  // The screen's existing summary reads these names, so they stay -- derived
  // from what was actually typed rather than fixed.
  // Cash in hand at close PLUS what was dropped in the safe during the shift
  // (580): both are cash the station holds.
  const droppedFor = (id: string) => dropList?.byAttendant.find((t) => t.attendantId === id);
  const droppedTotal = (dropList?.byAttendant ?? []).reduce((t, x) => t + x.dropped, 0);
  const cashPhysical = Object.values(declared).reduce((t, d) => t + (d.cash || 0), 0) + droppedTotal;
  // Everything declared, cash and every channel. It added five channels picked
  // by name (MTN, Airtel, M-Pesa, Tigo, Visa), so a voucher or any channel
  // named otherwise was typed in and then left out of "counted".
  const actualCashCounted = cashPhysical + sumTender(/./);
  // Each channel's total, for the printed sheet.
  const tenderTotal = (code: string) => Object.values(declared).reduce((t, d) => t + (d.tenders[code] || 0), 0);

  // What the SERVER says, once the supervisor has run the check. Null until
  // then -- and the close is not offered until it has run.
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [closing, setClosing] = useState(false);

  // Rollovers the supervisor has ASSERTED, per assignment. Never inferred: a
  // reading lower than the opening is either a totalizer that rolled past its
  // last digit or a typing mistake, and the system cannot tell which. Only a
  // person looking at the pump head can.
  const [rollovers, setRollovers] = useState<Record<string, boolean>>({});
  // (1220) Why a tank is past tolerance, by tank: a stock gain or loss charged to no one.
  const [tankReasons, setTankReasons] = useState<Record<string, string>>({});
  const { user: me } = useAuth();
  const headOffice = ['head-office', 'system-admin'].includes((me?.role ?? '').toLowerCase().replace(/_/g, '-'));
  const [auditClose, setAuditClose] = useState(false);

  // Return to tank: the entry form.
  const [rttNozzle, setRttNozzle] = useState('');
  const [rttLitres, setRttLitres] = useState('');
  const [rttReason, setRttReason] = useState('');
  const [shiftStatus, setShiftStatus] = useState<'open' | 'closed'>('open');
  // What the close produced, for the links shown after it.
  const [closedAs, setClosedAs] = useState<{ id: string; exceptions: number; shorts: number } | null>(null);
  const [showCloseConfirm, setShowCloseConfirm] = useState(false);
  const printRef = useRef<HTMLDivElement | null>(null);
  const { showToast } = useToast();

  // ── Computed: Nozzle totals ──
  const allNozzles = pumps.flatMap(p => p.nozzles.map(n => ({
    ...n,
    pumpLabel: p.label,
    // Each nozzle keeps its own holder. This was the pump's FIRST attendant:
    // on a shared pump the next shift at a price change went to the wrong person.
    attendantId: n.attendantId ?? p.attendantId,
    // Nothing is "sold" until a closing reading is typed. Without the guard
    // every nozzle showed 0 minus its opening -- a six-figure NEGATIVE sale.
    // Each head is compared with its OWN opening (only deltas compare), which
    // the server now supplies. It was fixed at 0, so "Total Elec. Sales" read
    // 0.0 L on a shift that had sold fuel.
    elecSold: n.closeElec > 0 ? Math.max(0, n.closeElec - n.openElec) : 0,
    // A backwards reading counts as nothing sold until the supervisor asserts a
    // rollover; the server works out the rolled figure from the meter's digit
    // count, so the running total here stays conservative rather than guessing.
    manualSold: n.closeManual > 0 ? Math.max(0, n.closeManual - n.openManual) : 0,
    rtt: returns.filter((r) => r.nozzleId === n.nozzleId).reduce((a, r) => a + r.litres, 0),
    variance: 0,
  })));

  // ---- what is missing or does not add up before the close ----
  const [closeTried, setCloseTried] = useState(false);
  // The company's rule for the two meters: warned here as the close will judge it.
  const [meterTol, setMeterTol] = useState(1);
  // A row's problem, shown under it as soon as something is typed in it, not
  // only after Close is pressed. An untouched row says nothing yet.
  const liveIssue = (field: string, typed: boolean) =>
    typed ? closeIssues.find((x) => x.field === field) ?? null : null;
  const closeIssues = useMemo(() => {
    const c = new Checker();
    for (const n of allNozzles) {
      const f = `read:${n.id}`, name = `${n.pumpLabel} nozzle ${n.nozzleNo}`;
      if (!(n.closeManual > 0)) { c.error(f, `${name}: the closing meter reading is needed`); continue; }
      if (n.closeManual < n.openManual && rollovers[n.id] !== true)
        c.error(f, `${name}: ${n.closeManual.toLocaleString()} is below its opening of ${n.openManual.toLocaleString()} - check it, or tick that the meter rolled over`);
      if (n.closeManual >= n.openManual && rollovers[n.id] === true)
        c.warn(f, `${name}: rollover is ticked, but the reading is above the opening`);
      if (n.manualSold > 30000) c.warn(f, `${name}: ${Math.round(n.manualSold).toLocaleString()} L in one shift - check the reading`);
      // (730) the electronic meter too, its litres within 1 L of the manual's
      if (!(n.closeElec > 0)) { c.error(f, `${name}: the closing electronic meter reading is needed - both meters are read`); continue; }
      if (n.closeElec < n.openElec) { c.error(f, `${name}: electronic ${n.closeElec.toLocaleString()} is below its opening of ${n.openElec.toLocaleString()}`); continue; }
      const apart = (n.closeElec - n.openElec) - n.manualSold;
      if (rollovers[n.id] !== true && Math.abs(apart) > meterTol && (n.meterReason ?? '').trim().length < 5)
        c.error(f, `${name}: the meters are ${apart > 0 ? '+' : ''}${apart.toFixed(2)} L apart - at most ${meterTol} L. Check both readings, or say why`);
    }
    for (const t of tanks) {
      const f = `dip:${t.id}`;
      if (t.closingDip === null) { c.error(f, `${t.label}: the closing dip is needed (0 if empty)`); continue; }
      if (t.closingDip < 0) { c.error(f, `${t.label}: a dip cannot be negative`); continue; }
      if (t.closingDip > t.capacity) { c.error(f, `${t.label}: ${t.closingDip.toLocaleString()} L is more than the tank holds (${t.capacity.toLocaleString()} L)`); continue; }
      // What the meters say should be left: opening, plus deliveries, less what
      // its nozzles pumped. The gap is this shift's loss -- seen BEFORE closing.
      const pumped = allNozzles.filter((n) => n.tankId === t.id).reduce((a, n) => a + n.manualSold - n.rtt, 0);
      const expected = t.openingDip + t.deliveries - pumped;
      const gap = t.closingDip - expected;
      if (allNozzles.filter((n) => n.tankId === t.id).every((n) => n.closeManual > 0) && Math.abs(gap) > Math.max(50, t.capacity * 0.005))
        c.warn(f, `${t.label}: ${gap > 0 ? '+' : ''}${Math.round(gap).toLocaleString()} L against what the meters leave (${Math.round(expected).toLocaleString()} L) - re-dip; if it is real, it will need explaining`);
    }
    return c.issues;
  }, [allNozzles, tanks, rollovers, meterTol]);
  const gateClose = (): boolean => {
    setCloseTried(true);
    if (hasErrors(closeIssues)) {
      showToast(`Fix the ${errorCount(closeIssues)} thing(s) marked in red before closing`, 'error');
      return false;
    }
    return true;
  };

  const totalElecSold = allNozzles.reduce((s, n) => s + n.elecSold, 0);
  const totalManualSold = allNozzles.reduce((s, n) => s + n.manualSold, 0);
  const totalMeterVariance = totalElecSold - totalManualSold;

  // ── Computed: Tank dippings ──
  const tankTotals = tanks.map(t => ({
    ...t,
    consumed: t.openingDip - (t.closingDip ?? 0) + t.deliveries,
    fillPct: ((t.closingDip ?? 0) / t.capacity) * 100,
  }));
  const totalDipConsumed = tankTotals.reduce((s, t) => s + t.consumed, 0);
  // A tank not yet dipped has no consumption; reading its blank as 0 showed the
  // whole tank as lost before anyone had dipped it.
  const dipsPending = tanks.some((t) => t.closingDip === null);

  // ── Computed: cash ──
  // Discounts are recorded during the shift against the attendant who gave
  // them, and the server takes them off what that attendant owes. This screen
  // had its own discount and expense lists that were never saved: what was
  // typed there changed "net sales" on screen and then vanished.
  const discountsGiven = preview ? preview.cashUps.reduce((t, c) => t + c.discountTotal, 0) : null;
  const cashShort = preview ? preview.cashUps.reduce((t, c) => t + Math.max(0, c.unallocated), 0) : 0;
  const isShort = cashShort > 0;

  // ── Computed: Gain/Loss per grade ──
  const gradeGainLoss = Object.entries(
    allNozzles.reduce((acc, n) => {
      // Mechanical, net of return-to-tank. Without the RTT term, litres
      // poured back showed here as a GAIN -- the same litres the attendant was
      // being charged for as a sale.
      acc[n.grade] = (acc[n.grade] || 0) + Math.max(0, n.manualSold - n.rtt);
      return acc;
    }, {} as Record<string, number>)
  ).map(([grade, elecTotal]) => {
    const dipConsumed = tankTotals.filter(t => t.grade === grade).reduce((s, t) => s + t.consumed, 0);
    const gl = elecTotal - dipConsumed;
    // The shift's own price for this grade, from the same function the close
    // uses. It was FUEL_PRICES[grade] || 5000 -- a hardcoded table with an
    // invented fallback, different again from the 5,150 used for cash.
    const price = prices[grade] ?? 0;
    return { grade, elecTotal, dipConsumed, gl, glValue: gl * price };
  });

  // The server's variance per tank once checked (every holding, handovers
  // included); until then the screen's own estimate.
  const serverGl = preview ? preview.tanks.reduce((t, x) => t + (x.varianceLitres ?? 0), 0) : null;
  const serverGlValue = preview ? preview.tanks.reduce((t, x) => t + (x.varianceLitres ?? 0) * (prices[x.productCode] ?? 0), 0) : null;
  const totalGainLoss = serverGl ?? (dipsPending ? 0 : gradeGainLoss.reduce((s, g) => s + g.gl, 0));
  const totalGainLossValue = serverGlValue ?? (dipsPending ? 0 : gradeGainLoss.reduce((s, g) => s + g.glValue, 0));

  // ── Accounting balance check ──
  // What the meters say is owed: each nozzle's MECHANICAL litres, less any
  // return to tank, at that grade's shift price.
  //
  // It was totalElecSold * 5150 -- one invented price across every grade, on
  // the electronic head, with no RTT. Three errors in one line, and the server
  // disagreed with all of them: it bills the mechanical totalizer, per grade,
  // net of returns. This is only a running guide while typing; the figure an
  // attendant is held to comes back from close-preview.
  const expectedFromMeters = allNozzles.reduce(
    (t, n) => t + Math.max(0, n.manualSold - n.rtt) * (prices[n.grade] ?? 0),
    0,
  );
  // Once checked with the server, its figures: they include litres sold by an
  // attendant who handed over, which the boxes on this screen (current holders
  // only) cannot see. The estimate showed UGX 153,600 against 231,150 owed.
  const expectedShown = preview ? preview.cashUps.reduce((t, c) => t + c.fuelValue, 0) : expectedFromMeters;
  const totalRtt = allNozzles.reduce((t, n) => t + n.rtt, 0);
  // Litres the attendants answer for: the manual meters, less returns to tank.
  const totalMetered = allNozzles.reduce((t, n) => t + Math.max(0, n.manualSold - n.rtt), 0);

  // ── How far the close has got ──
  // "Meter readings entered" was ticked by ONE reading anywhere; the close
  // needs both meters on every nozzle (730), so the tick now says that.
  const nozzlesRead = allNozzles.filter((n) => n.closeManual > 0 && n.closeElec > 0).length;
  const allRead = allNozzles.length > 0 && nozzlesRead === allNozzles.length;
  const errorsOn = (prefix: string) => closeIssues.filter((x) => x.level === 'error' && x.field.startsWith(prefix)).length;
  const readErrors = errorsOn('read:');
  const dipErrors = errorsOn('dip:');
  const tanksDipped = tanks.filter((t) => t.closingDip !== null).length;
  const counted = attendants.filter((a) => declared[a.id] !== undefined).length;
  const unexplained = preview
    ? preview.cashUps.filter((c) => c.unallocated > 0 && decl(c.staffId).shortageReason.trim().length < 5).length
    : 0;
  // (1220) A tank past the litres tolerance is a stock gain or loss, not an
  // attendant's debt: the server refuses the close until it is explained.
  const tanksPast = preview ? preview.tanks.filter((x) => x.withinTolerance === false) : [];
  const tanksUnexplained = tanksPast.filter((x) => (tankReasons[x.tankId] ?? '').trim().length < 5).length;

  // Each item says what is done (label) and what to do (action), and which step
  // does it. The list only said what was missing, and could not be pressed.
  const accountingItems: { label: string; action: string; ok: boolean; step: StepKey }[] = [
    { label: 'Both meters read on every nozzle', action: 'Read both meters on every nozzle', ok: allRead && readErrors === 0, step: 'meters' },
    { label: 'Every tank dipped', action: 'Dip every tank (0 if empty)', ok: tanks.length > 0 && !dipsPending && dipErrors === 0, step: 'dippings' },
    { label: "Every attendant's cash counted", action: "Count each attendant's cash", ok: attendants.length > 0 && counted === attendants.length, step: 'sales' },
    { label: 'Checked with the server', action: 'Check the numbers with the server', ok: preview !== null, step: 'sales' },
    // Every unallocated shilling is either zero or a named shortage with a
    // reason -- the server's rule, read from the server's answer.
    { label: 'Every shortage explained', action: 'Give a reason for each shortage', ok: preview !== null && unexplained === 0, step: 'sales' },
    { label: 'Every tank past tolerance explained', action: 'Say why each tank is past tolerance', ok: preview !== null && tanksUnexplained === 0, step: 'sales' },
    { label: 'Every nozzle held by someone', action: 'Put someone on every nozzle', ok: pumps.every(p => p.attendantId !== ''), step: 'attendants' },
  ];
  const canCloseShift = accountingItems.every(i => i.ok);
  const firstMissing = accountingItems.find((i) => !i.ok) ?? null;
  const doneCount = accountingItems.filter((i) => i.ok).length;

  // ── The steps, in the order the work is done ──
  const stepState: Record<StepKey, { done: boolean; note: string; bad?: boolean }> = {
    meters: {
      done: allRead && readErrors === 0,
      bad: allRead && readErrors > 0,
      note: allNozzles.length === 0 ? 'No nozzles'
        : !allRead ? `${nozzlesRead} of ${allNozzles.length} read`
        : readErrors > 0 ? `${readErrors} to fix` : 'All read',
    },
    dippings: {
      done: tanks.length > 0 && !dipsPending && dipErrors === 0,
      bad: !dipsPending && dipErrors > 0,
      note: tanks.length === 0 ? 'No tanks'
        : dipsPending ? `${tanksDipped} of ${tanks.length} dipped`
        : dipErrors > 0 ? `${dipErrors} to fix` : 'All dipped',
    },
    sales: {
      done: attendants.length > 0 && counted === attendants.length && preview !== null && unexplained === 0,
      bad: unexplained > 0,
      note: attendants.length === 0 ? 'Nobody to cash up'
        : counted < attendants.length ? `${counted} of ${attendants.length} counted`
        : !preview ? 'Check with the server'
        : unexplained > 0 ? `${unexplained} short: say why` : 'Checked',
    },
    gainloss: {
      done: canCloseShift,
      note: canCloseShift ? 'Ready to close' : `${accountingItems.length - doneCount} left`,
    },
    attendants: {
      done: pumps.every(p => p.attendantId !== ''),
      note: `${pumps.filter(p => p.attendantId).length} of ${pumps.length} pumps held`,
    },
    expenses: { done: true, note: discountsGiven === null ? 'After the check' : `${cur()} ${fmt(discountsGiven, moneyPlaces())} discounts` },
  };

  // ── Handlers ──
  const updateNozzle = (pumpId: string, nozzleId: string, field: keyof Nozzle, value: number | string) => {
    setPreview(null);   // a changed meter voids the server's last verdict
    setPumps(prev => prev.map(p => p.id === pumpId
      ? { ...p, nozzles: p.nozzles.map(n => n.id === nozzleId ? { ...n, [field]: value } : n) }
      : p
    ));
  };

  const updateTank = (id: string, field: keyof Tank, value: number | null) => {
    setTanks(prev => prev.map(t => t.id === id ? { ...t, [field]: value } : t));
    setPreview(null);   // a changed dip voids the server's last verdict
  };



  const handleCloseShift = () => {
    // Not a dead button: it takes the supervisor to the first thing left.
    if (!canCloseShift) {
      if (firstMissing) {
        goStep(firstMissing.step);
        showToast(`Before closing: ${firstMissing.action.toLowerCase()}`, 'error');
      }
      return;
    }
    setShowCloseConfirm(true);
  };

  /** The request the server's close takes -- the same body for preview and close. */
  const buildRequest = () => {
    const undipped = tanks.filter((t) => t.closingDip === null);
    if (undipped.length > 0) {
      throw new Error(`Dip every tank before closing - ${undipped.map((t) => t.label).join(', ')} ${undipped.length === 1 ? 'has' : 'have'} no closing dip. An empty tank is dipped as 0.`);
    }
    return buildBody();
  };

  const buildBody = () => ({
    // (1230) Head office on a visit closes as an AUDIT close.
    reason: auditClose ? 'AUDIT' : 'SCHEDULED',
    readings: allNozzles
      .filter((n) => n.closeManual > 0)
      .map((n) => ({
        assignmentId: n.id,
        volumeTotalizer: n.closeManual,
        electronicTotalizer: n.closeElec > 0 ? n.closeElec : null,
        differenceReason: (n.meterReason ?? '').trim() || null,
        amountTotalizer: null,
        // Only what the supervisor ticked. This was briefly inferred from
        // closing < opening, which would have waved any mistyped reading past
        // METER_ROLLBACK as a "rollover" -- the one rule that exists because a
        // backwards meter and a typo look identical to software.
        isRollover: rollovers[n.id] === true,
        photoUrl: null,
        evidenceReason: null,
        capturedAt: null,
      })),
    // EVERY tank, 0 included. This kept only dips above zero: a blank tank was
    // dropped silently, and a genuinely empty tank could never be dipped --
    // the close requires every tank, so that station could not close at all.
    dips: tanks
      .map((t) => ({
        tankId: t.id,
        productLitres: t.closingDip as number,
        varianceReason: (tankReasons[t.id] ?? '').trim() || null,
        waterLitres: null,
        dipMm: null,
        waterDipMm: null,
        temperatureC: null,
        photoUrl: null,
        capturedAt: null,
      })),
    cashUps: attendants.map((a) => {
      const d = decl(a.id);
      return {
        attendantId: a.id,
        cash: d.cash || 0,
        tenders: Object.entries(d.tenders)
          .filter(([, v]) => v > 0)
          .map(([channelCode, amount]) => ({ channelCode, amount, reference: null, evidenceUrl: null })),
        shortageReason: d.shortageReason.trim() || null,
        notes: null,
      };
    }),
  });

  // ── A PRICE CHANGE THAT IS DUE ──
  //
  // A scheduled price change takes effect by CUTTING THE SHIFT: this one
  // closes at the old price and the next opens at the new one, so litres sold
  // either side are valued correctly. It is done here and nowhere else,
  // because cutting a shift needs exactly what a close needs -- the readings,
  // the dips and the cash -- and those are already on this screen.
  //
  // THE ROSTER CARRIES FORWARD: the same attendants keep the same nozzles, and
  // each one's closing totalizer becomes their opening totalizer. Nobody
  // walks off the forecourt because the price moved.
  const [pendingPrice, setPendingPrice] = useState<PendingPriceView | null>(null);

  useEffect(() => {
    void api
      .get<PendingPriceView[]>('/api/ops/prices/pending')
      .then((rows) => {
        const due = rows
          .filter((r) => new Date(r.effectiveFrom) <= new Date())
          .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))[0];
        setPendingPrice(due ?? null);
      })
      .catch(() => setPartial((x) => (x.includes('a price change due now') ? x : [...x, 'a price change due now'])));
  }, []);

  const executePriceBreak = async () => {
    if (!shiftId || !pendingPrice || !gateClose()) return;
    setClosing(true);
    try {
      const req = buildRequest();
      const r = await api.post<PriceBreakResult>(
        `/api/ops/prices/${pendingPrice.id}/execute`,
        {
          readings: req.readings,
          dips: req.dips,
          cashUps: req.cashUps,
          // The same people, the same nozzles, opening where they closed.
          nextRoster: allNozzles
            .filter((n) => n.closeManual > 0 && n.attendantId)
            .map((n) => ({
              nozzleId: n.nozzleId,
              attendantId: n.attendantId,
              volumeTotalizer: n.closeManual,
              electronicTotalizer: n.closeElec > 0 ? n.closeElec : null,   // (730) opening where it closed, both meters
              photoUrl: null,
            })),
        },
        { idempotencyKey: `break-${pendingPrice.id}-${shiftId}` },
      );
      setShiftStatus('closed');
      setClosedAs({ id: r.closedShiftId ?? shiftId, exceptions: 0, shorts: preview ? preview.cashUps.filter((c) => c.unallocated > 0).length : 0 });
      showToast(
        `Closed at the old price and reopened at ${pendingPrice.newPrice.toLocaleString()} for ${pendingPrice.productCode}`,
        'success',
      );
    } catch (e) {
      showToast((e as ApiError).message, 'error');
    } finally {
      setClosing(false);
    }
  };

  /**
   * Runs the REAL close and rolls it back. Every rule the database holds --
   * each litre classified, every shilling allocated, RTT deducted -- is applied
   * here, and the answer is what the supervisor sees before committing.
   */
  const runPreview = async () => {
    if (!shiftId || !gateClose()) return;
    setPreviewing(true);
    try {
      const r = await api.post<PreviewResult>(`/api/shifts/${shiftId}/close-preview`, buildRequest());
      setPreview(r);
      const short = r.cashUps.filter((c) => !c.isBalanced);
      showToast(
        short.length === 0
          ? 'Every attendant balances. The shift can close.'
          : `${short.length} attendant(s) short or over — recount, or give the reason for each shortage`,
        short.length === 0 ? 'success' : 'error',
      );
    } catch (e) {
      // The server's refusal, in its own words. It names the nozzle, the tank
      // or the person -- replacing it with "something went wrong" would hide
      // exactly what the supervisor needs to fix.
      showToast((e as ApiError).message, 'error');
    } finally {
      setPreviewing(false);
    }
  };

  const confirmClose = async () => {
    if (!gateClose()) return;
    if (!shiftId) return;
    setClosing(true);
    try {
      const r = await api.post<CloseResult>(`/api/shifts/${shiftId}/close`, buildRequest(), {
        // Derived from the shift, never a fresh uuid: a retried close must be
        // recognised as the same close, or a flaky connection closes twice.
        idempotencyKey: `close-${shiftId}`,
      });
      setShiftStatus('closed');
      setClosedAs({ id: shiftId, exceptions: r.exceptions, shorts: preview ? preview.cashUps.filter((c) => c.unallocated > 0).length : 0 });
      setShowCloseConfirm(false);
      showToast(
        `Shift closed: ${r.meterEvents} meters, ${r.tanksReconciled} tanks, ${r.cashUps} cash-ups` +
          (r.exceptions > 0 ? ` — ${r.exceptions} exception(s) raised for a manager` : ''),
        'success',
      );
    } catch (e) {
      // Only a server success marks it closed. The old version set the status
      // locally and toasted success without ever calling the server -- the
      // shift stayed open in the database while the screen said it was done.
      setShowCloseConfirm(false);
      showToast((e as ApiError).message, 'error');
    } finally {
      setClosing(false);
    }
  };

  /** Record a return to tank against a nozzle, then re-read the shift's returns. */
  const recordRtt = async () => {
    if (!shiftId) return;
    const litres = Number(rttLitres);
    if (!rttNozzle || !(litres > 0) || rttReason.trim().length < 5) {
      showToast('Choose the nozzle, the litres returned, and say why (at least five characters)', 'error');
      return;
    }
    try {
      await api.post<{ id: string }>(`/api/v1/shifts/${shiftId}/rtt`, {
        nozzleId: rttNozzle,
        litres,
        reason: rttReason.trim(),
        witnessedBy: null,
      }, {
        // A retried RTT would relieve the attendant of the same litres twice --
        // a second write-off of their liability for fuel returned once.
        submission: `rtt:${shiftId}`,
      });
      await loadClosure(shiftId);
      setRttLitres('');
      setRttReason('');
      setPreview(null); // the numbers changed; the old verdict no longer applies
      showToast(`${litres} L returned to tank recorded`, 'success');
    } catch (e) {
      showToast((e as ApiError).message, 'error');
    }
  };

  const handlePrint = () => { window.print(); showToast('Printing shift report...', 'success'); };




  const priceBreakBanner = pendingPrice && shiftStatus === 'open' && (
    <div className="rounded-xl border p-4 mb-4 space-y-2" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--warning)' }}>
      <h2 className="text-sm font-semibold" style={{ color: 'var(--warning)' }}>
        A price change is due
      </h2>
      <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
        {pendingPrice.productCode} moves
        {pendingPrice.oldPrice ? ` from ${pendingPrice.oldPrice.toLocaleString()}` : ''} to{' '}
        {pendingPrice.newPrice.toLocaleString()}, effective{' '}
        {dateTime(pendingPrice.effectiveFrom)}. Closing this way cuts the
        shift: it closes at the old price and reopens immediately at the new one, with the
        same attendants on the same nozzles.
      </p>
      <button
        onClick={executePriceBreak}
        disabled={closing || !canCloseShift}
        className="w-full py-2 rounded-lg text-xs font-semibold"
        style={{
          background: 'var(--warning)', color: 'var(--accent-foreground)',
          opacity: closing || !canCloseShift ? 0.5 : 1,
        }}
      >
        {closing ? 'Closing...' : 'Close and reopen at the new price'}
      </button>
      {!canCloseShift && (
        <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
          The same checks apply as an ordinary close - finish those first.
        </p>
      )}
    </div>
  );

  if (loadingShift) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (shiftError === 'NO_OPEN_SHIFT') {
    // Said plainly. An empty meter table would read as "this shift has no
    // nozzles", which is a different and alarming claim.
    return (
      <div className="space-y-6">
        {/* Full width, as on the other two shift screens: inside the narrow
            message box below it squeezed its steps to a word a line. */}
        <ShiftJourney at="close" />
        <div className="max-w-md mx-auto mt-10 text-center">
        <p className="text-sm font-semibold text-foreground">No shift is open</p>
        <p className="text-sm mt-2" style={{ color: 'var(--muted-foreground)' }}>
          A shift has to be opened, with its nozzles rostered to attendants, before
          it can be closed. There is nothing to reconcile yet.
        </p>
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          <Link href="/shift-operations" className="btn-primary px-4 py-2 rounded-lg text-sm font-medium">Open a shift</Link>
          <Link href="/shift-closure/reports" className="btn-secondary px-4 py-2 rounded-lg text-sm font-medium">See closed shifts</Link>
        </div>
        </div>
      </div>
    );
  }

  if (shiftError) {
    return (
      <div className="max-w-md mx-auto mt-16 text-center">
        <p className="text-sm font-semibold" style={{ color: 'var(--destructive)' }}>
          Could not load the open shift
        </p>
        <p className="text-sm mt-2" style={{ color: 'var(--muted-foreground)' }}>{shiftError}</p>
      </div>
    );
  }

  return (
    <>
      {priceBreakBanner}
    <>
      <style>{`
        @media print {
          body * { visibility: hidden; }
          #shift-print-area, #shift-print-area * { visibility: visible; }
          #shift-print-area { position: absolute; left: 0; top: 0; width: 100%; }
          .no-print { display: none !important; }
        }
      `}</style>

      {/* Close confirm modal */}
      {showCloseConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ backgroundColor: 'rgba(0,0,0,0.7)' }}>
          <EscapeCloses onClose={() => setShowCloseConfirm(false)} />
          <div className="rounded-2xl border p-6 w-full max-w-md" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-xl flex items-center justify-center" style={{ backgroundColor: 'color-mix(in srgb, var(--success) 15%, transparent)' }}>
                <Icon name="CheckCircleIcon" size={20} style={{ color: 'var(--success)' } as React.CSSProperties} />
              </div>
              <div>
                <h3 className="text-base font-bold text-foreground">Close this shift?</h3>
                <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>Everything is in. A closed shift cannot be reopened.</p>
              </div>
            </div>
            <div className="space-y-2 mb-5">
              {[
                { label: 'Owed by the attendants', value: fmtUGX(expectedShown) },
                { label: 'Handed in', value: fmtUGX(actualCashCounted) },
                { label: 'Short, raised against attendants', value: fmtUGX(cashShort), color: cashShort > 0 ? 'var(--danger)' : 'var(--success)' },
                { label: 'Tank gain or loss', value: `${totalGainLoss >= 0 ? '+' : ''}${fmt(totalGainLoss, 2)} L` },
              ].map(row => (
                <div key={row.label} className="flex justify-between text-xs py-1.5 border-b" style={{ borderColor: 'var(--border)' }}>
                  <span style={{ color: 'var(--muted-foreground)' }}>{row.label}</span>
                  <span className="font-bold font-mono-nums" style={{ color: row.color || 'var(--foreground)' }}>{row.value}</span>
                </div>
              ))}
            </div>
            <div className="flex gap-3">
              <button onClick={() => setShowCloseConfirm(false)} className="flex-1 py-2 rounded-xl text-sm font-medium border" style={{ borderColor: 'var(--border)', color: 'var(--foreground)' }}>Cancel</button>
              <button onClick={confirmClose} disabled={closing} className="flex-1 py-2 rounded-xl text-sm font-bold" style={{ backgroundColor: 'var(--success)', color: '#fff', opacity: closing ? 0.6 : 1 }}>{closing ? 'Closing…' : 'Close shift'}</button>
            </div>
          </div>
        </div>
      )}

      <div className="space-y-6 fade-in">
        <ShiftJourney at="close" />
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 no-print">
          <div>
            <h1 className="text-xl sm:text-2xl font-bold text-foreground">Shift closure</h1>
            <p className="text-sm mt-1" style={{ color: 'var(--muted-foreground)' }}>Four steps: read the meters, dip the tanks, count each attendant&apos;s cash, then check and close.</p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {/* Past shifts are one tap away in the shift bar above. */}
            <button onClick={handlePrint} className="flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium border transition-colors hover:bg-muted" style={{ borderColor: 'var(--border)', color: 'var(--foreground)' }}>
              <Icon name="PrinterIcon" size={15} />Print
            </button>
            {shiftStatus === 'open' ? (
              <button onClick={handleCloseShift} className="flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-all" style={{ backgroundColor: canCloseShift ? 'var(--primary)' : 'var(--muted)', color: canCloseShift ? 'var(--primary-foreground)' : 'var(--muted-foreground)', cursor: canCloseShift ? 'pointer' : 'not-allowed' }}>
                <Icon name="LockClosedIcon" size={15} />Close shift
              </button>
            ) : (
              <span className="flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium" style={{ backgroundColor: 'color-mix(in srgb, var(--success) 10%, transparent)', color: 'var(--success)' }}>
                <Icon name="CheckCircleIcon" size={15} />Shift closed
              </span>
            )}
          </div>
        </div>

        {/* Shift info bar */}
        <div className="rounded-xl border p-3 sm:p-4 flex flex-wrap items-center gap-x-4 gap-y-2 no-print" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
          <div className="flex items-center gap-2">
            <Icon name="CalendarDaysIcon" size={15} style={{ color: 'var(--muted-foreground)' } as React.CSSProperties} />
            <span className="px-3 py-1.5 rounded-lg text-sm font-mono-nums" style={{ background: 'var(--muted)', color: 'var(--foreground)' }}>{shiftDate}</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium" style={{ color: 'var(--muted-foreground)' }}>Shift:</span>
            <span className="px-3 py-1 rounded-md text-xs font-semibold" style={{ backgroundColor: 'var(--primary)', color: 'var(--primary-foreground)' }}>
              {shiftLabelCode ? shiftLabelName(shiftLabelCode) : '—'}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Icon name="BuildingStorefrontIcon" size={15} style={{ color: 'var(--muted-foreground)' } as React.CSSProperties} />
            {/* Only a station's own staff are shown its name here. For head office
                this was a site picker that changed nothing but the printed
                header: the screen closes the shift that is open. */}
            {isSiteManager && assignedSite ? (
              <span className="px-3 py-1.5 rounded-lg text-xs font-semibold" style={{ background: 'color-mix(in srgb, var(--info-light) 10%, transparent)', color: 'var(--info-light)', border: '1px solid color-mix(in srgb, var(--info-light) 20%, transparent)' }}>
                {assignedSite}
              </span>
            ) : (
              <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>The shift open now</span>
            )}
          </div>
          <div className="ml-auto">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold" style={{ backgroundColor: shiftStatus === 'open' ? 'color-mix(in srgb, var(--warning) 15%, transparent)' : 'color-mix(in srgb, var(--success) 15%, transparent)', color: shiftStatus === 'open' ? 'var(--warning)' : 'var(--success)' }}>
              <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: shiftStatus === 'open' ? 'var(--warning)' : 'var(--success)' }} />
              {shiftStatus === 'open' ? 'Open' : 'Closed'}
            </span>
          </div>
        </div>

        {/* After the close: what it produced, and where each part now lives.
            The screen used to say "Shift closed" and stop there. */}
        {shiftStatus === 'closed' && closedAs && (
          <div data-after-close className="rounded-xl border p-4 space-y-3 no-print" style={{ borderColor: 'color-mix(in srgb, var(--success) 30%, transparent)', backgroundColor: 'color-mix(in srgb, var(--success) 6%, transparent)' }}>
            <div>
              <p className="text-sm font-semibold" style={{ color: 'var(--success)' }}>This shift is closed</p>
              <p className="text-xs mt-1" style={{ color: 'var(--muted-foreground)' }}>
                {closedAs.shorts > 0
                  ? `${closedAs.shorts} shortage${closedAs.shorts === 1 ? ' was' : 's were'} raised against ${closedAs.shorts === 1 ? 'an attendant' : 'attendants'}. `
                  : 'Every attendant balanced. '}
                {closedAs.exceptions > 0
                  ? `${closedAs.exceptions} matter${closedAs.exceptions === 1 ? '' : 's'} went to a manager to look at.`
                  : 'Nothing went to a manager.'}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Link href={`/shift-closure/reports?shift=${closedAs.id}`} className="btn-primary px-3 py-2 rounded-lg text-sm font-medium">Open this shift&apos;s report</Link>
              {closedAs.shorts > 0 && (
                <Link href="/attendant-shorts" className="btn-secondary px-3 py-2 rounded-lg text-sm font-medium">See the shortages raised</Link>
              )}
              <Link href="/losses" className="btn-secondary px-3 py-2 rounded-lg text-sm font-medium">Tank losses</Link>
              <button onClick={handlePrint} className="btn-secondary px-3 py-2 rounded-lg text-sm font-medium">Print the closure sheet</button>
              <Link href="/shift-operations" className="btn-secondary px-3 py-2 rounded-lg text-sm font-medium">Open the next shift</Link>
            </div>
          </div>
        )}

        {/* How far the close has got, and the one thing to do next. It was a
            grid of red crosses that could not be pressed. */}
        {shiftStatus === 'open' && (
          <div data-close-progress className="rounded-xl border p-4 no-print flex flex-col sm:flex-row sm:items-center gap-3" style={{ backgroundColor: 'var(--card)', borderColor: canCloseShift ? 'color-mix(in srgb, var(--success) 35%, transparent)' : 'var(--border)' }}>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-semibold text-foreground">
                {canCloseShift ? 'Everything is in. The shift can close.' : `${doneCount} of ${accountingItems.length} done before this shift can close`}
              </p>
              {firstMissing && (
                <p className="text-xs mt-0.5" style={{ color: 'var(--muted-foreground)' }}>Next: {firstMissing.action}</p>
              )}
              <div className="mt-2 h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--muted)' }} aria-hidden="true">
                <div className="h-full rounded-full transition-all" style={{ width: `${(doneCount / accountingItems.length) * 100}%`, backgroundColor: canCloseShift ? 'var(--success)' : 'var(--primary)' }} />
              </div>
            </div>
            {headOffice && (
              <label className="inline-flex items-center gap-1.5 text-xs" data-audit-close>
                <input type="checkbox" checked={auditClose} onChange={(e) => setAuditClose(e.target.checked)} />
                Audit close (head office visit)
              </label>
            )}
            {canCloseShift ? (
              <button onClick={handleCloseShift} className="btn-primary px-4 py-2 rounded-lg text-sm font-semibold">Close the shift</button>
            ) : firstMissing && (
              <button onClick={() => goStep(firstMissing.step)} className="btn-secondary px-4 py-2 rounded-lg text-sm font-medium inline-flex items-center gap-1.5">
                Go to {[...MAIN_STEPS, ...MORE_STEPS].find((x) => x.key === firstMissing.step)?.label.toLowerCase()}
                <Icon name="ArrowRightIcon" size={14} />
              </button>
            )}
          </div>
        )}

        {/* The four figures, each shown only once it means something. "Daily
            gain/loss 15.0 L LOSS" appeared after one dip; "Net sales UGX 0" sat
            beside UGX 81,750 owed. Each opens the step it comes from. */}
        {/* Not on a phone: there the steps and their work come first, and each
            figure is in its own step. */}
        <div className="hidden sm:grid grid-cols-2 lg:grid-cols-4 gap-3 no-print">
          {([
            { label: 'Litres sold', to: 'meters', value: allRead ? `${fmt(totalMetered, 1)} L` : '\u2014', note: allRead ? 'manual meters, less returns' : `${nozzlesRead} of ${allNozzles.length} nozzles read`, color: 'var(--foreground)' },
            { label: 'Owed by attendants', to: 'sales', value: allRead ? fmtUGX(expectedShown) : '\u2014', note: preview ? 'checked with the server' : allRead ? 'estimate until checked' : 'after the meters', color: 'var(--foreground)' },
            // The server's figure or none. The screen's own estimate cannot see
            // litres sold by someone who handed over: it showed -15.0 L "loss"
            // on a shift the server then put at 0.0.
            { label: 'Tank gain or loss', to: 'gainloss', value: preview ? `${totalGainLoss >= 0 ? '+' : ''}${fmt(totalGainLoss, 1)} L` : '\u2014', note: preview ? (totalGainLoss >= 0 ? 'gain' : 'loss') : allRead && !dipsPending ? 'after the check' : 'after the meters and dips', color: preview ? (totalGainLoss >= 0 ? 'var(--success)' : 'var(--danger)') : 'var(--foreground)' },
            { label: 'Cash short', to: 'sales', value: preview ? fmtUGX(cashShort) : '\u2014', note: preview ? (isShort ? 'raised against attendants' : 'every attendant balances') : 'after the check', color: preview ? (isShort ? 'var(--danger)' : 'var(--success)') : 'var(--foreground)' },
          ] as { label: string; to: StepKey; value: string; note: string; color: string }[]).map(card => (
            <div key={card.label} className="rounded-xl p-3 sm:p-4 border" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
                 {...rowOpen(() => goStep(card.to), `${card.label}: open the step behind it`)}>
              <p className="text-xs font-medium" style={{ color: 'var(--muted-foreground)' }}>{card.label}</p>
              <p className="text-base sm:text-lg font-bold font-mono-nums mt-1" style={{ color: card.color }}>{card.value}</p>
              <p className="text-xs mt-0.5" style={{ color: 'var(--muted-foreground)' }}>{card.note}</p>
            </div>
          ))}
        </div>

        {/* The steps. Numbered in the order the work is done, each saying how
            far it has got; on a phone they scroll sideways. */}
        <nav ref={stepsRef} aria-label="Steps to close the shift" className="no-print space-y-2 scroll-mt-20">
          <ol className="flex gap-2 overflow-x-auto pb-1">
            {MAIN_STEPS.map((st, i) => {
              const state = stepState[st.key];
              const on = activeTab === st.key;
              return (
                <li key={st.key} className="flex-none sm:flex-1 min-w-[10.5rem]">
                  <button data-step={st.key} aria-current={on ? 'step' : undefined} onClick={() => goStep(st.key)}
                    className="w-full text-left rounded-xl border px-3 py-2.5 flex items-center gap-3 transition-colors hover:bg-overlay/[0.04]"
                    style={{ backgroundColor: on ? 'var(--card)' : 'transparent', borderColor: on ? 'var(--primary)' : 'var(--border)' }}>
                    <span className="w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold shrink-0"
                      style={{
                        backgroundColor: state.done ? 'var(--success)' : state.bad ? 'var(--danger)' : on ? 'var(--primary)' : 'var(--muted)',
                        color: state.done || state.bad ? '#fff' : on ? 'var(--primary-foreground)' : 'var(--muted-foreground)',
                      }}>
                      {state.done ? <Icon name="CheckIcon" size={14} /> : i + 1}
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-foreground truncate">{st.label}</span>
                      <span className="block text-xs truncate" style={{ color: state.bad ? 'var(--danger)' : 'var(--muted-foreground)' }}>{state.note}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span style={{ color: 'var(--muted-foreground)' }}>Also:</span>
            {MORE_STEPS.map((st) => (
              <button key={st.key} data-step={st.key} aria-current={activeTab === st.key ? 'step' : undefined} onClick={() => goStep(st.key)}
                className="px-3 py-1.5 rounded-full border transition-colors hover:bg-overlay/[0.04]"
                style={{ borderColor: activeTab === st.key ? 'var(--primary)' : 'var(--border)', color: activeTab === st.key ? 'var(--primary)' : 'var(--foreground)' }}>
                <span>{st.label}</span> <span style={{ color: 'var(--muted-foreground)' }}>· {stepState[st.key].note}</span>
              </button>
            ))}
          </div>
        </nav>

        {/* Once closed, the steps are read, not edited. */}
        <fieldset disabled={shiftStatus === 'closed'} className="min-w-0 m-0 p-0 border-0 space-y-6">
        {/* Tab: Attendant Allocation */}
        {activeTab === 'attendants' && (
          <div className="space-y-4">
            <div className="rounded-xl border overflow-hidden" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
              <div className="px-5 py-4 border-b flex items-center gap-2" style={{ borderColor: 'var(--border)' }}>
                <Icon name="UserGroupIcon" size={16} style={{ color: 'var(--primary)' } as React.CSSProperties} />
                <h2 className="text-sm font-semibold text-foreground">Who held each nozzle</h2>
                <span className="ml-auto text-xs px-2 py-0.5 rounded-full" style={{ backgroundColor: 'color-mix(in srgb, var(--primary) 10%, transparent)', color: 'var(--primary)' }}>
                  {pumps.filter(p => p.attendantId).length}/{pumps.length} allocated
                </span>
              </div>
              <p className="px-5 pt-3 text-xs" style={{ color: 'var(--muted-foreground)' }}>
                Set when the shift opened. A nozzle changes hands by a handover on{' '}
                <a href="/shift-operations" className="font-semibold" style={{ color: 'var(--primary)' }}>Shift operations</a>,
                so each attendant answers for the litres they pumped.
              </p>
              <div className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
                {pumps.map(pump => {
                  // Nothing is sold until a closing reading is typed (as allNozzles).
                  const soldOn = (n: Nozzle) => (n.closeElec > 0 ? Math.max(0, n.closeElec - n.openElec) : 0);
                  const pumpSales = pump.nozzles.reduce((s, n) => s + soldOn(n), 0);
                  const holders = Array.from(new Set(pump.nozzles.map((n) => n.attendantName).filter(Boolean)));
                  return (
                    <div key={pump.id} className="rounded-xl border p-4" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--muted)' }}>
                      <div className="flex items-center justify-between mb-3">
                        <div className="flex items-center gap-2">
                          <div className="w-8 h-8 rounded-lg flex items-center justify-center font-bold text-sm" style={{ backgroundColor: 'var(--primary)', color: 'var(--primary-foreground)' }}>
                            P{pump.pumpNo}
                          </div>
                          <div>
                            <p className="text-sm font-semibold text-foreground">{pump.label}</p>
                            <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>{pump.nozzles.length} nozzles · {fmt(pumpSales, 1)} L sold</p>
                          </div>
                        </div>
                        {holders.length > 0 && (
                          <span className="text-xs px-2 py-0.5 rounded-full font-medium" style={{ backgroundColor: 'color-mix(in srgb, var(--success) 10%, transparent)', color: 'var(--success)' }}>{holders.join(', ')}</span>
                        )}
                      </div>
                      <div className="space-y-1">
                        {pump.nozzles.map(n => (
                          <div key={n.id} className="flex items-center gap-2 text-xs">
                            <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: n.gradeColor }} />
                            <span style={{ color: 'var(--muted-foreground)' }}>Nozzle {n.nozzleNo}:</span>
                            <span className="font-medium text-foreground">{n.grade}</span>
                            <span data-holder="" style={{ color: 'var(--muted-foreground)' }}>{n.attendantName ?? 'No one'}</span>
                            <span className="ml-auto font-mono-nums" style={{ color: 'var(--primary)' }}>{n.closeElec > 0 ? `${fmt(soldOn(n), 1)} L` : 'not read'}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* Tab: Meter Readings */}
        {activeTab === 'meters' && (
          <div className="space-y-4">
            {/* ROLLOVER. Asked only where a closing reading is LOWER than the
                opening -- asked on every nozzle it would be ticked without
                reading. Unticked, the server refuses the backwards meter by
                name, which is the safe failure. */}
            {allNozzles.some((n) => n.closeManual > 0 && n.closeManual < n.openManual) && (
              <div className="rounded-xl border p-4 space-y-2" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--danger)' }}>
                <h2 className="text-sm font-semibold" style={{ color: 'var(--danger)' }}>
                  Meter reads lower than it opened
                </h2>
                {allNozzles
                  .filter((n) => n.closeManual > 0 && n.closeManual < n.openManual)
                  .map((n) => (
                    <label key={n.id} className="flex items-center gap-2 text-xs">
                      <input
                        type="checkbox"
                        checked={rollovers[n.id] === true}
                        onChange={(e) => {
                          setRollovers((prev) => ({ ...prev, [n.id]: e.target.checked }));
                          setPreview(null);
                        }}
                      />
                      <span>
                        {n.pumpLabel} N{n.nozzleNo}: opened {n.openManual.toLocaleString()}, closing{' '}
                        {n.closeManual.toLocaleString()}. Tick ONLY if the totalizer rolled past its last
                        digit. Otherwise the reading is wrong — correct it.
                      </span>
                    </label>
                  ))}
              </div>
            )}

            {/* RETURN TO TANK. Litres the meter counted that went back into the
                tank. Deducted from what the attendant owes and put back in the
                tank book. Recorded by a supervisor, with a reason, because it
                is the easiest place in a forecourt to hide theft: sell twenty
                litres for cash and declare them "returned". */}
            <div className="rounded-xl border p-4 space-y-3" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-foreground">Return to tank (RTT)</h2>
                <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
                  {totalRtt > 0 ? `${totalRtt.toLocaleString()} L returned this shift` : 'None recorded'}
                </span>
              </div>
              {returns.length > 0 && (
                <div className="space-y-1">
                  {returns.map((r) => (
                    <p key={r.id} className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
                      <strong className="text-foreground">{r.nozzleLabel}</strong> · {r.litres.toLocaleString()} L · {r.reason} ·
                      recorded by {r.recordedBy}
                    </p>
                  ))}
                </div>
              )}
              <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))' }}>
                <select className="input-field text-xs" value={rttNozzle} onChange={(e) => setRttNozzle(e.target.value)}>
                  <option value="">Nozzle…</option>
                  {allNozzles.map((n) => (
                    <option key={n.id} value={n.nozzleId ?? ''}>
                      {n.pumpLabel} · N{n.nozzleNo} · {n.grade}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  min={0}
                  className="input-field text-xs"
                  placeholder="Litres returned"
                  value={rttLitres}
                  onChange={(e) => setRttLitres(e.target.value)}
                />
                <input
                  className="input-field text-xs"
                  placeholder="Why? e.g. line flushed after repair"
                  value={rttReason}
                  onChange={(e) => setRttReason(e.target.value)}
                />
                <button
                  onClick={recordRtt}
                  className="btn-primary py-2 rounded-lg text-xs font-semibold">
                  Record RTT
                </button>
              </div>
            </div>

            {pumps.map(pump => (
              <div key={pump.id} className="rounded-xl border overflow-hidden" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
                <div className="px-5 py-3 border-b flex items-center gap-3" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--muted)' }}>
                  <div className="w-7 h-7 rounded-lg flex items-center justify-center font-bold text-xs" style={{ backgroundColor: 'var(--primary)', color: 'var(--primary-foreground)' }}>P{pump.pumpNo}</div>
                  <span className="text-sm font-semibold text-foreground">{pump.label}</span>
                  <span className="text-xs px-2 py-0.5 rounded-full" style={{ backgroundColor: 'color-mix(in srgb, var(--primary) 10%, transparent)', color: 'var(--primary)' }}>
                    {pump.nozzles.length} nozzles
                  </span>
                  <span className="ml-auto text-xs" style={{ color: 'var(--muted-foreground)' }}>
                    Held by: <span className="font-medium text-foreground">{Array.from(new Set(pump.nozzles.map((n) => n.attendantName).filter(Boolean))).join(', ') || 'No one'}</span>
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr style={{ borderBottom: '1px solid var(--border)', backgroundColor: 'rgba(0,0,0,0.1)' }}>
                        {['Nozzle', 'Grade', 'Tank', 'Open elec.', 'Close elec.', 'Elec. sold', 'Open manual', 'Close manual', 'Manual sold', 'Variance'].map(h => (
                          <th key={h} className="px-3 py-2.5 text-left text-xs font-semibold" style={{ color: 'var(--muted-foreground)' }}>
                            {h === 'Open elec.' ? <Term k="electronic">{h}</Term> : h === 'Open manual' ? <Term k="manual">{h}</Term> : h === 'Variance' ? <Term k="divergence">{h}</Term> : h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {pump.nozzles.map((n, i) => {
                        // Blank until a closing reading is typed: 0 minus the opening is not a sale.
                        const elecSold = n.closeElec > 0 ? n.closeElec - n.openElec : 0;
                        const manualSold = n.closeManual > 0 ? n.closeManual - n.openManual : 0;
                        const variance = n.closeElec > 0 && n.closeManual > 0 ? elecSold - manualSold : 0;
                        const tank = tanks.find(t => t.id === n.tankId);
                        return (
                          <React.Fragment key={n.id}>
                          <tr style={{ borderBottom: i < pump.nozzles.length - 1 ? '1px solid var(--border)' : 'none' }} className="hover:bg-muted/30">
                            <td className="px-3 py-2.5 text-xs font-medium text-foreground">Nozzle {n.nozzleNo}</td>
                            <td className="px-3 py-2.5">
                              <span className="text-xs font-medium px-2 py-0.5 rounded-full" style={{ backgroundColor: `color-mix(in srgb, ${n.gradeColor} 13%, transparent)`, color: n.gradeColor }}>{n.grade}</span>
                            </td>
                            <td className="px-3 py-2.5 text-xs" style={{ color: 'var(--muted-foreground)' }}>{tank?.label || n.tankId}</td>
                            <td className="px-3 py-2.5">
                              {/* carried from the last close; not typed here */}
                              <span className="font-mono-nums text-xs" title="Carried from this nozzle's last close">{n.openElec.toLocaleString()}</span>
                            </td>
                            <td className="px-3 py-2.5">
                              <input aria-label={`Closing electronic meter, ${pump.label} nozzle ${n.nozzleNo}`} type="number" value={n.closeElec} onChange={e => updateNozzle(pump.id, n.id, 'closeElec', Number(e.target.value))} className="input-field py-1 px-2 text-xs w-28 font-mono-nums" />
                            </td>
                            <td className="px-3 py-2.5 font-mono-nums text-xs font-semibold" style={{ color: 'var(--primary)' }}>{fmt(elecSold, 1)} L</td>
                            <td className="px-3 py-2.5">
                              <span className="font-mono-nums text-xs" title="Carried from this nozzle's last close">{n.openManual.toLocaleString()}</span>
                            </td>
                            <td className="px-3 py-2.5">
                              <input aria-label={`Closing manual meter, ${pump.label} nozzle ${n.nozzleNo}`} type="number" style={fieldStyle(closeIssues, `read:${n.id}`, closeTried || n.closeManual > 0 || n.closeElec > 0)} value={n.closeManual} onChange={e => updateNozzle(pump.id, n.id, 'closeManual', Number(e.target.value))} className="input-field py-1 px-2 text-xs w-28 font-mono-nums" />
                            </td>
                            <td className="px-3 py-2.5 font-mono-nums text-xs font-semibold text-foreground">{fmt(manualSold, 1)} L</td>
                            <td className="px-3 py-2.5">
                              <span className="text-xs font-bold font-mono-nums px-2 py-0.5 rounded-full" style={{ backgroundColor: Math.abs(variance) <= meterTol ? 'color-mix(in srgb, var(--success) 10%, transparent)' : 'color-mix(in srgb, var(--danger) 10%, transparent)', color: Math.abs(variance) <= meterTol ? 'var(--success)' : 'var(--danger)' }}>
                                {variance >= 0 ? '+' : ''}{fmt(variance, 2)} L
                              </span>
                              {n.closeElec > 0 && n.closeManual > 0 && Math.abs(variance) > meterTol && (
                                <input className="input-field text-xs mt-1 w-56" aria-label="Why the meters differ"
                                       placeholder={`More than ${meterTol} L apart: why? (goes to the manager)`}
                                       value={n.meterReason ?? ''}
                                       onChange={e => updateNozzle(pump.id, n.id, 'meterReason', e.target.value)} />
                              )}
                            </td>
                          </tr>
                          {(() => {
                            const live = liveIssue(`read:${n.id}`, n.closeManual > 0 || n.closeElec > 0);
                            return live && (
                              <tr data-live-issue={live.level}>
                                <td colSpan={10} className="px-3 pb-2 text-xs" style={{ color: live.level === 'error' ? 'var(--danger)' : 'var(--warning)' }}>{live.message}</td>
                              </tr>
                            );
                          })()}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
            {/* Totals */}
            <div className="rounded-xl border p-4 flex flex-wrap gap-6" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
              {[
                { label: 'Total Elec. Sold', value: `${fmt(totalElecSold, 1)} L`, color: 'var(--primary)' },
                { label: 'Total manual sold', value: `${fmt(totalManualSold, 1)} L`, color: 'var(--foreground)' },
                { label: 'Total variance', value: `${totalMeterVariance >= 0 ? '+' : ''}${fmt(totalMeterVariance, 2)} L`, color: allNozzles.every((n) => Math.abs((n.closeElec - n.openElec) - (n.closeManual - n.openManual)) <= meterTol) ? 'var(--success)' : 'var(--danger)' },
              ].map(row => (
                <div key={row.label}>
                  <p className="text-xs mb-0.5" style={{ color: 'var(--muted-foreground)' }}>{row.label}</p>
                  <p className="text-lg font-bold font-mono-nums" style={{ color: row.color }}>{row.value}</p>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Tab: Dippings */}
        {activeTab === 'dippings' && (
          <div className="rounded-xl border overflow-hidden" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
            <div className="px-5 py-4 border-b flex items-center gap-2" style={{ borderColor: 'var(--border)' }}>
              <Icon name="BeakerIcon" size={16} style={{ color: 'var(--primary)' } as React.CSSProperties} />
              <h2 className="text-sm font-semibold text-foreground">Tank dips</h2>
              <span className="ml-2 text-xs" style={{ color: 'var(--muted-foreground)' }}>Nozzles across different pumps sharing the same grade draw from the same tank</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border)', backgroundColor: 'var(--muted)' }}>
                    {['Tank', 'Grade', 'Pumps drawing', 'Opening dip', 'Deliveries', 'Closing dip', 'Consumed', 'Capacity', 'Fill %'].map(h => (
                      <th key={h} className="px-4 py-3 text-left text-xs font-semibold" style={{ color: 'var(--muted-foreground)' }}>
                        {h === 'Closing dip' ? <Term k="dip">{h}</Term> : h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {tankTotals.map((t, i) => {
                    const drawingPumps = pumps.filter(p => p.nozzles.some(n => n.tankId === t.id));
                    return (
                      <React.Fragment key={t.id}>
                      <tr style={{ borderBottom: i < tankTotals.length - 1 ? '1px solid var(--border)' : 'none' }} className="hover:bg-muted/30">
                        <td className="px-4 py-3 text-xs font-medium text-foreground">{t.label}</td>
                        <td className="px-4 py-3">
                          <span className="text-xs font-medium px-2 py-0.5 rounded-full" style={{ backgroundColor: `color-mix(in srgb, ${t.gradeColor} 13%, transparent)`, color: t.gradeColor }}>{t.grade}</span>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex gap-1 flex-wrap">
                            {drawingPumps.map(p => (
                              <span key={p.id} className="text-xs px-1.5 py-0.5 rounded font-medium" style={{ backgroundColor: 'var(--muted)', color: 'var(--foreground)' }}>P{p.pumpNo}</span>
                            ))}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <span className="font-mono-nums text-xs text-foreground" title="Dipped when the shift opened">{fmt(t.openingDip, 1)}</span>
                        </td>
                        <td className="px-4 py-3">
                          <span className="font-mono-nums text-xs text-foreground" title="Received on the Deliveries screen during this shift">{fmt(t.deliveries, 1)}</span>
                        </td>
                        <td className="px-4 py-3">
                          <input aria-label={`Closing dip, ${t.label}`} type="number" style={fieldStyle(closeIssues, `dip:${t.id}`, closeTried || t.closingDip !== null)} value={t.closingDip ?? ''} onChange={e => updateTank(t.id, 'closingDip', e.target.value === '' ? null : Number(e.target.value))} className="input-field py-1 px-2 text-xs w-24 font-mono-nums" />
                        </td>
                        <td className="px-4 py-3 font-mono-nums text-xs font-semibold" style={{ color: 'var(--primary)' }}>{t.closingDip === null ? '\u2014' : `${fmt(t.consumed, 1)} L`}</td>
                        <td className="px-4 py-3 font-mono-nums text-xs text-foreground">{fmt(t.capacity)} L</td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <div className="w-16 h-2 rounded-full" style={{ backgroundColor: 'var(--muted)' }}>
                              <div className="h-full rounded-full" style={{ width: `${Math.min(100, t.fillPct)}%`, backgroundColor: t.fillPct < 20 ? 'var(--danger)' : t.fillPct < 40 ? 'var(--warning)' : 'var(--success)' }} />
                            </div>
                            <span className="text-xs font-mono-nums" style={{ color: t.fillPct < 20 ? 'var(--danger)' : 'var(--muted-foreground)' }}>{fmt(t.fillPct, 1)}%</span>
                          </div>
                        </td>
                      </tr>
                      {(() => {
                        const live = liveIssue(`dip:${t.id}`, t.closingDip !== null);
                        return live && (
                          <tr data-live-issue={live.level}>
                            <td colSpan={9} className="px-4 pb-2 text-xs" style={{ color: live.level === 'error' ? 'var(--danger)' : 'var(--warning)' }}>{live.message}</td>
                          </tr>
                        );
                      })()}
                      </React.Fragment>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr style={{ borderTop: '2px solid var(--border)', backgroundColor: 'var(--muted)' }}>
                    <td colSpan={6} className="px-4 py-3 text-xs font-bold text-foreground">Total consumed</td>
                    <td className="px-4 py-3 font-mono-nums text-sm font-bold" style={{ color: 'var(--primary)' }}>{dipsPending ? '\u2014' : `${fmt(totalDipConsumed, 1)} L`}</td>
                    <td colSpan={2} />
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        )}

        {/* Tab: Sales & Payments */}
        {activeTab === 'sales' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="rounded-xl border overflow-hidden" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
              <div className="px-5 py-4 border-b flex items-center gap-2" style={{ borderColor: 'var(--border)' }}>
                <Icon name="BanknotesIcon" size={16} style={{ color: 'var(--success)' } as React.CSSProperties} />
                <h2 className="text-sm font-semibold text-foreground">Cash and payments</h2>
              </div>
              <div className="p-5 space-y-3">
                {/* PER ATTENDANT, because the server's cash-up is. A shortage is
                    raised against a named person; a shift-wide total cannot say
                    who is short. This replaced eight shift-level fields that were
                    pre-filled with 3.68 million shillings of invented takings. */}
                {attendants.length === 0 && (
                  <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
                    Nobody is rostered on this shift, so there is no cash to declare.
                  </p>
                )}
                {attendants.map((a) => {
                  const d = decl(a.id);
                  const pc = preview?.cashUps.find((c) => c.staffId === a.id);
                  return (
                    <div
                      key={a.id}
                      className="rounded-lg border p-3 space-y-2"
                      style={{ borderColor: pc && !pc.isBalanced ? 'var(--danger)' : 'var(--border)' }}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-semibold text-foreground">{a.name}</span>
                        <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>{a.badge}</span>
                      </div>
                      {(() => {
                        const dr = droppedFor(a.id);
                        return (
                          <p className="text-xs flex items-center justify-between" style={{ color: 'var(--muted-foreground)' }}>
                            <span>Already dropped in the safe</span>
                            <span>
                              {dr ? `${cur()} ${fmt(dr.dropped, moneyPlaces())} · ${dr.drops} drop${dr.drops === 1 ? '' : 's'}` : 'none'}
                            </span>
                          </p>
                        );
                      })()}
                      <label className="flex items-center justify-between gap-3 text-xs">
                        <span title="Count only what the attendant still holds. Drops above are already counted.">Cash still held (not dropped)</span>
                        <input
                          type="number"
                          min={0}
                          className="input-field w-40 text-right"
                          value={d.cash || ''}
                          placeholder="0"
                          onChange={(e) => {
                            setDecl(a.id, { cash: Number(e.target.value) });
                            setPreview(null);
                          }}
                        />
                      </label>
                      {/* (590) The most an attendant carried -- their largest drop or
                          this cash -- over the cap is flagged at close. Said here, before
                          it happens, so the supervisor can record any drop not yet entered. */}
                      {dropList && dropList.cap > 0 && (d.cash || 0) > dropList.cap && (
                        <p className="text-[11px]" style={{ color: 'var(--warning)' }}>
                          ⚠ {cur()} {fmt(d.cash || 0, moneyPlaces())} carried since the last drop is more than the {cur()} {fmt(dropList.cap, moneyPlaces())} cap
                          and will be flagged. If some of it went into the safe, record that drop first.
                        </p>
                      )}
                      {channels.map((ch) => (
                        <label key={ch.code} className="flex items-center justify-between gap-3 text-xs">
                          <span>
                            {ch.name}
                            {ch.tillNumber ? ` · till ${ch.tillNumber}` : ''}
                          </span>
                          <input
                            type="number"
                            min={0}
                            className="input-field w-40 text-right"
                            value={d.tenders[ch.code] || ''}
                            placeholder="0"
                            onChange={(e) => {
                              setDecl(a.id, { tenders: { ...d.tenders, [ch.code]: Number(e.target.value) } });
                              setPreview(null);
                            }}
                          />
                        </label>
                      ))}
                      {pc && (
                        // (730) The statement, from the meters to the cash in hand. Every
                        // line is the server's, from the close it would make.
                        <div className="text-xs pt-2 border-t space-y-0.5" style={{ borderColor: 'var(--border)' }} data-statement={pc.staffId}>
                          {[
                            ['Metered (manual)', `${fmt(pc.meteredLitres, 1)} L`],
                            ['less pump tests, own use, returned to tank', `-${fmt(pc.testLitres + pc.ownUseLitres + pc.returnedLitres, 1)} L`],
                            ['= litres sold', `${fmt(pc.soldLitres, 1)} L`],
                            ['Fuel sold', `${cur()} ${fmt(pc.fuelValue, moneyPlaces())}`],
                            ['+ shop sales', `${cur()} ${fmt(pc.shopValue, moneyPlaces())}`],
                            ['- mobile money', `${cur()} ${fmt(pc.mobileMoney, moneyPlaces())}`],
                            ['- card and vouchers', `${cur()} ${fmt(pc.cardAndVouchers, moneyPlaces())}`],
                            ['- credit sales', `${cur()} ${fmt(pc.creditTotal, moneyPlaces())}`],
                            ['- agreed prices', `${cur()} ${fmt(pc.agreedPrices, moneyPlaces())}`],
                            ['- discounts', `${cur()} ${fmt(pc.discountTotal, moneyPlaces())}`],
                            ['- dropped in the safe', `${cur()} ${fmt(pc.cashDropped, moneyPlaces())}`],
                            // Cents no one can hand in: shown to the cent, against no one.
                            ...(pc.rounding ? [[`- rounded to whole ${cur()}`, `${cur()} ${fmt(pc.rounding, 2)}`]] : []),
                            ['= cash expected now', `${cur()} ${fmt(pc.expectedCash, moneyPlaces())}`],
                            ['cash counted', `${cur()} ${fmt(pc.cashAtClose, moneyPlaces())}`],
                          ].map(([k, v]) => (
                            <div key={k} className="flex justify-between" style={{ color: k.startsWith('=') ? 'var(--foreground)' : 'var(--muted-foreground)', fontWeight: k.startsWith('=') ? 600 : 400 }}>
                              <span>{k}</span><span className="font-mono-nums">{v}</span>
                            </div>
                          ))}
                          <div className="flex justify-between font-bold pt-1" style={{ color: pc.isBalanced ? 'var(--success)' : 'var(--danger)' }}>
                            <span>{pc.isBalanced ? 'Balances' : pc.unallocated > 0 ? 'Short' : 'Over'}</span>
                            <span className="font-mono-nums">{pc.isBalanced ? '—' : `${cur()} ${fmt(Math.abs(pc.unallocated), moneyPlaces())}`}</span>
                          </div>
                        </div>
                      )}
                      {pc && !pc.isBalanced && (
                        <input
                          className="input-field text-xs"
                          placeholder="Why is this attendant short? It becomes a receivable against them."
                          value={d.shortageReason}
                          onChange={(e) => setDecl(a.id, { shortageReason: e.target.value })}
                        />
                      )}
                    </div>
                  );
                })}
                {shiftId && <DryCustody shiftId={shiftId} assignments={[]} mode="count" />}
                {tanksPast.length > 0 && (
                  <div data-tank-reasons className="rounded-lg border p-3 space-y-2" style={{ borderColor: 'var(--border)' }}>
                    <p className="text-xs font-semibold">Tanks past tolerance</p>
                    <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
                      Posted as a stock gain or loss, charged to no one. Say why before closing.
                    </p>
                    {tanksPast.map((x) => (
                      <div key={x.tankId} className="space-y-1">
                        <div className="flex justify-between text-xs">
                          <span>{x.code}</span>
                          <span className="font-mono-nums" style={{ color: (x.varianceLitres ?? 0) < 0 ? 'var(--danger)' : 'var(--success)' }}>
                            {(x.varianceLitres ?? 0) >= 0 ? '+' : ''}{fmt(x.varianceLitres ?? 0, 1)} L
                          </span>
                        </div>
                        <input
                          className="input-field text-xs"
                          aria-label={`Why is ${x.code} past tolerance?`}
                          placeholder={`Why is ${x.code} ${(x.varianceLitres ?? 0) < 0 ? 'short' : 'over'}? It is posted as a stock loss or gain.`}
                          value={tankReasons[x.tankId] ?? ''}
                          onChange={(ev) => setTankReasons((r) => ({ ...r, [x.tankId]: ev.target.value }))}
                        />
                      </div>
                    ))}
                  </div>
                )}
                <IssueSummary issues={closeIssues} tried={closeTried} />
                <button
                  onClick={runPreview}
                  disabled={previewing || !shiftId}
                  className="btn-primary w-full py-2 rounded-lg text-sm font-semibold">
                  {previewing ? 'Checking against the server…' : 'Check the numbers with the server'}
                </button>
              </div>
            </div>

            <div className="rounded-xl border overflow-hidden self-start lg:sticky lg:top-20" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
              <div className="px-5 py-4 border-b flex items-center gap-2" style={{ borderColor: 'var(--border)' }}>
                <Icon name="ExclamationTriangleIcon" size={16} style={{ color: 'var(--danger)' } as React.CSSProperties} />
                <h2 className="text-sm font-semibold text-foreground">What is owed and what was handed in</h2>
              </div>
              <div className="p-5 space-y-3">
                {[
                  { label: preview ? 'Owed by the attendants (checked)' : 'Owed so far (an estimate until checked)', term: 'expected' as const, value: fmtUGX(expectedShown), color: 'var(--foreground)' },
                  { label: 'Handed in: cash, drops and every payment channel', value: fmtUGX(actualCashCounted), color: 'var(--foreground)' },
                  { label: cashShort >= 0 ? 'Cash short' : 'Cash over', term: 'short' as const, value: preview ? fmtUGX(Math.abs(cashShort)) : '\u2014', color: preview && cashShort > 0 ? 'var(--danger)' : 'var(--foreground)' },
                  { label: 'Discounts given, already off what each owes', value: discountsGiven === null ? '\u2014' : fmtUGX(discountsGiven), color: 'var(--foreground)' },
                ].map((row: { label: string; term?: 'expected' | 'short'; value: string; color: string }) => (
                  <div key={row.label} className="flex justify-between items-center gap-3 py-2 border-b last:border-0" style={{ borderColor: 'var(--border)' }}>
                    <span className="text-xs font-medium" style={{ color: 'var(--muted-foreground)' }}>{row.term ? <Term k={row.term}>{row.label}</Term> : row.label}</span>
                    <span className="text-sm font-bold font-mono-nums whitespace-nowrap" style={{ color: row.color }}>{row.value}</span>
                  </div>
                ))}
                {/* The verdict only once the server has given it: before the
                    check this said "Cash balanced" with nothing counted. */}
                {preview ? (
                  <div className="p-3 rounded-lg mt-2" style={{ backgroundColor: isShort ? 'color-mix(in srgb, var(--danger) 8%, transparent)' : 'color-mix(in srgb, var(--success) 8%, transparent)', border: `1px solid ${isShort ? 'color-mix(in srgb, var(--danger) 20%, transparent)' : 'color-mix(in srgb, var(--success) 20%, transparent)'}` }}>
                    <div className="flex items-center gap-2">
                      <Icon name={isShort ? 'ExclamationTriangleIcon' : 'CheckCircleIcon'} size={14} style={{ color: isShort ? 'var(--danger)' : 'var(--success)' } as React.CSSProperties} />
                      <span className="text-xs font-semibold" style={{ color: isShort ? 'var(--danger)' : 'var(--success)' }}>
                        {isShort ? `Short by ${cur()} ${fmt(cashShort, moneyPlaces())}: each shortage needs a reason, and becomes owed by that attendant` : 'Every attendant balances'}
                      </span>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs pt-1" style={{ color: 'var(--muted-foreground)' }}>
                    Count each attendant&apos;s cash on the left, then check the numbers with the server. Its answer, attendant by attendant, decides who is short.
                  </p>
                )}
              </div>
            </div>
            {/* (1320) Where this shift ends on each statement: optional. */}
            {shiftId && <ChannelCutoffs shiftId={shiftId} editable />}
          </div>
        )}

        {/* Discounts and expenses. This tab had forms for both that were never
            saved: typed entries changed the totals on screen and vanished. */}
        {activeTab === 'expenses' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="rounded-xl border overflow-hidden" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
              <div className="px-5 py-4 border-b flex items-center gap-2" style={{ borderColor: 'var(--border)' }}>
                <Icon name="ReceiptPercentIcon" size={16} style={{ color: 'var(--violet)' } as React.CSSProperties} />
                <h2 className="text-sm font-semibold text-foreground">Discounts given this shift</h2>
              </div>
              <div className="p-5 space-y-3 text-sm">
                {preview === null ? (
                  <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
                    Shown once the numbers are checked with the server, on{' '}
                    <button type="button" onClick={() => goStep('sales')} className="font-semibold" style={{ color: 'var(--primary)' }}>cash from attendants</button>.
                  </p>
                ) : preview.cashUps.filter((c) => c.discountTotal > 0).length === 0 ? (
                  <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>No discounts were given this shift.</p>
                ) : (
                  preview.cashUps.filter((c) => c.discountTotal > 0).map((c) => (
                    <div key={c.staffId} className="flex justify-between items-center gap-3 py-1.5 border-b last:border-0" style={{ borderColor: 'var(--border)' }}>
                      <span className="text-xs text-foreground">{c.fullName}</span>
                      <span className="text-sm font-mono-nums font-semibold">{fmtUGX(c.discountTotal)}</span>
                    </div>
                  ))
                )}
                <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
                  A discount is recorded during the shift, against the attendant who gave it, on{' '}
                  <Link href="/shift-operations" className="font-semibold" style={{ color: 'var(--primary)' }}>Shift operations</Link>.
                  It comes off what that attendant owes, in their statement.
                </p>
              </div>
            </div>

            <div className="rounded-xl border overflow-hidden" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
              <div className="px-5 py-4 border-b flex items-center gap-2" style={{ borderColor: 'var(--border)' }}>
                <Icon name="ReceiptRefundIcon" size={16} style={{ color: 'var(--warning)' } as React.CSSProperties} />
                <h2 className="text-sm font-semibold text-foreground">Expenses</h2>
              </div>
              <div className="p-5 space-y-3">
                <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
                  Expenses are kept by day and station, not by shift, so they are not part of any attendant&apos;s cash.
                  Record them, and approve them, on Expenses.
                </p>
                <Link href={`/expenses?from=${shiftDate}`} className="btn-secondary inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium">
                  Expenses for {shiftDate}
                  <Icon name="ArrowRightIcon" size={14} />
                </Link>
              </div>
            </div>
          </div>
        )}

        {/* Tab: Gain/Loss */}
        {activeTab === 'gainloss' && (
          <div className="space-y-6">
          {shiftStatus === 'open' && (
            <div data-close-checklist className="rounded-xl border overflow-hidden" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
              <div className="px-5 py-4 border-b" style={{ borderColor: 'var(--border)' }}>
                <h2 className="text-sm font-semibold text-foreground">Before the shift can close</h2>
                <p className="text-xs mt-0.5" style={{ color: 'var(--muted-foreground)' }}>Each line opens the step that does it.</p>
              </div>
              <ul className="divide-y" style={{ borderColor: 'var(--border)' }}>
                {accountingItems.map((item) => (
                  <li key={item.label}>
                    <button type="button" onClick={() => goStep(item.step)} className="w-full flex items-center gap-3 px-5 py-3 text-left transition-colors hover:bg-overlay/[0.04]">
                      <span className="w-5 h-5 rounded-full flex items-center justify-center shrink-0" style={{ backgroundColor: item.ok ? 'color-mix(in srgb, var(--success) 18%, transparent)' : 'color-mix(in srgb, var(--danger) 14%, transparent)' }}>
                        <Icon name={item.ok ? 'CheckIcon' : 'XMarkIcon'} size={11} style={{ color: item.ok ? 'var(--success)' : 'var(--danger)' } as React.CSSProperties} />
                      </span>
                      <span className="flex-1 text-sm" style={{ color: item.ok ? 'var(--muted-foreground)' : 'var(--foreground)' }}>{item.ok ? item.label : item.action}</span>
                      {!item.ok && <Icon name="ChevronRightIcon" size={14} style={{ color: 'var(--muted-foreground)' } as React.CSSProperties} />}
                    </button>
                  </li>
                ))}
              </ul>
              <div className="px-5 py-4 border-t" style={{ borderColor: 'var(--border)' }}>
                <button onClick={handleCloseShift} disabled={!canCloseShift} className="btn-primary w-full py-2.5 rounded-lg text-sm font-semibold">
                  {canCloseShift ? 'Close the shift' : `${accountingItems.length - doneCount} left before closing`}
                </button>
              </div>
            </div>
          )}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="rounded-xl border overflow-hidden" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
              <div className="px-5 py-4 border-b flex items-center gap-2" style={{ borderColor: 'var(--border)' }}>
                <Icon name="ArrowTrendingUpIcon" size={16} style={{ color: 'var(--primary)' } as React.CSSProperties} />
                <h2 className="text-sm font-semibold text-foreground">Gain or loss, this shift</h2>
              </div>
              <div className="p-5 space-y-3">
                {[
                  // The manual meters, less returns: what the loss is worked from and
                  // what attendants are billed on. It was labelled "Electronic".
                  { label: 'Litres through the meters', to: 'meters', value: allRead ? `${fmt(totalMetered, 1)} L` : '\u2014', color: 'var(--foreground)' },
                  { label: 'Dipping consumed total', to: 'dippings', value: dipsPending ? '\u2014' : `${fmt(totalDipConsumed, 1)} L`, color: 'var(--foreground)' },
                  { label: preview ? 'Gain or loss (litres), checked' : 'Gain or loss (litres), estimate', to: 'dippings', term: 'variance' as const, value: dipsPending ? '\u2014 (dip every tank)' : `${totalGainLoss >= 0 ? '+' : ''}${fmt(totalGainLoss, 2)} L`, color: totalGainLoss >= 0 ? 'var(--success)' : 'var(--danger)' },
                  { label: 'Gain or loss (value)', to: 'dippings', value: dipsPending ? '\u2014' : `${totalGainLossValue < 0 ? '-' : '+'}${cur()} ${fmt(Math.abs(totalGainLossValue), moneyPlaces())}`, color: totalGainLossValue >= 0 ? 'var(--success)' : 'var(--danger)' },
                ].map((row: { label: string; to?: string; term?: 'variance'; value: string; color: string }) => (
                  <div key={row.label} className="flex justify-between items-center py-2 border-b last:border-0" style={{ borderColor: 'var(--border)' }}
                       {...(row.to ? rowOpen(() => goStep(row.to as StepKey), `${row.label}: open the ${row.to === 'meters' ? 'meter readings' : 'dips'} behind it`) : {})}>
                    <span className="text-xs font-medium" style={{ color: 'var(--muted-foreground)' }}>{row.term ? <Term k={row.term}>{row.label}</Term> : row.label}</span>
                    <span className="text-sm font-bold font-mono-nums" style={{ color: row.color }}>{row.value}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl border overflow-hidden" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
              <div className="px-5 py-4 border-b flex items-center gap-2" style={{ borderColor: 'var(--border)' }}>
                <Icon name="ChartBarIcon" size={16} style={{ color: 'var(--primary)' } as React.CSSProperties} />
                <h2 className="text-sm font-semibold text-foreground">Gain or loss by fuel</h2>
              </div>
              <div className="p-5 space-y-4">
                {gradeGainLoss.map(g => {
                  const gradeColor = tanks.find(t => t.grade === g.grade)?.gradeColor || 'var(--success)';
                  return (
                    <div key={g.grade} className="space-y-1.5 rounded-lg p-1 -m-1" {...rowOpen(() => goStep('dippings'), `${g.grade}: open the tank dips behind it`)}>
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-medium px-2 py-0.5 rounded-full" style={{ backgroundColor: `color-mix(in srgb, ${gradeColor} 13%, transparent)`, color: gradeColor }}>{g.grade}</span>
                        <span className="text-sm font-bold font-mono-nums" style={{ color: g.gl >= 0 ? 'var(--success)' : 'var(--danger)' }}>{g.gl >= 0 ? '+' : ''}{fmt(g.gl, 2)} L</span>
                      </div>
                      <div className="flex justify-between text-xs" style={{ color: 'var(--muted-foreground)' }}>
                        <span>Meters: {fmt(g.elecTotal, 1)} L · Dips: {fmt(g.dipConsumed, 1)} L</span>
                        <span style={{ color: g.glValue >= 0 ? 'var(--success)' : 'var(--danger)' }}>{g.glValue >= 0 ? '+' : '-'}{cur()} {fmt(Math.abs(g.glValue), moneyPlaces())}</span>
                      </div>
                      <div className="w-full h-2 rounded-full" style={{ backgroundColor: 'var(--muted)' }}>
                        <div className="h-full rounded-full" style={{ width: `${Math.min(100, (g.dipConsumed / (g.elecTotal || 1)) * 100)}%`, backgroundColor: gradeColor }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
          </div>
        )}

        </fieldset>

        {/* Next step, at the foot of each step's work. */}
        {shiftStatus === 'open' && (() => {
          const at = MAIN_STEPS.findIndex((x) => x.key === activeTab);
          const next = at >= 0 ? MAIN_STEPS[at + 1] : undefined;
          return next ? (
            <div className="flex justify-end no-print">
              <button onClick={() => goStep(next.key)} className="btn-secondary px-4 py-2 rounded-lg text-sm font-medium inline-flex items-center gap-1.5">
                Next: {next.label.toLowerCase()}
                <Icon name="ArrowRightIcon" size={14} />
              </button>
            </div>
          ) : null;
        })()}

        {/* Printable statement */}
        <div id="shift-print-area" ref={printRef} className="hidden print:block p-8 bg-white text-black">
          <div className="text-center mb-6 border-b-2 border-black pb-4">
            <h1 className="text-xl font-bold">Shift closure statement</h1>
            <p className="text-sm">{isSiteManager && assignedSite ? `${assignedSite} | ` : ''}Date: {shiftDate} | Shift: {shiftLabelCode ? shiftLabelName(shiftLabelCode) : '—'}</p>
          </div>
          <div className="mb-4">
            <h2 className="font-bold text-sm mb-2 border-b">Pump attendant allocation</h2>
            {pumps.flatMap(p => p.nozzles.map(n => {
              const att = attendants.find(a => a.id === n.attendantId);
              return (
                <div key={n.id} className="flex justify-between text-xs py-0.5">
                  <span>{p.label} nozzle {n.nozzleNo} ({n.grade})</span><span>{n.attendantName || 'No one'} ({att?.badge || '—'})</span>
                </div>
              );
            }))}
          </div>
          <div className="grid grid-cols-2 gap-8 mb-4">
            <div>
              <h2 className="font-bold text-sm mb-2 border-b">Meter readings (manual, less returns)</h2>
              {allNozzles.map(n => (
                <div key={n.id} className="flex justify-between text-xs py-0.5">
                  <span>{n.pumpLabel} N{n.nozzleNo} ({n.grade})</span><span>{fmt(Math.max(0, n.manualSold - n.rtt), 1)} L</span>
                </div>
              ))}
              <div className="flex justify-between text-sm font-bold border-t mt-1 pt-1">
                <span>Total</span><span>{fmt(totalMetered, 1)} L</span>
              </div>
            </div>
            <div>
              <h2 className="font-bold text-sm mb-2 border-b">Dipping records</h2>
              {tankTotals.map(t => (
                <div key={t.id} className="flex justify-between text-xs py-0.5">
                  <span>{t.label}</span><span>{fmt(t.consumed, 1)} L</span>
                </div>
              ))}
              <div className="flex justify-between text-sm font-bold border-t mt-1 pt-1">
                <span>Total</span><span>{fmt(totalDipConsumed, 1)} L</span>
              </div>
            </div>
          </div>
          <div className="mb-4">
            <h2 className="font-bold text-sm mb-2 border-b">Handed in</h2>
            <div className="grid grid-cols-2 gap-4">
              {([['Cash and safe drops', cashPhysical], ...channels.map((ch) => [ch.name, tenderTotal(ch.code)])] as [string, number][]).map(([l, v]) => (
                <div key={l} className="flex justify-between text-xs py-0.5"><span>{l}</span><span>{cur()} {fmt(v, moneyPlaces())}</span></div>
              ))}
              <div className="flex justify-between text-sm font-bold border-t pt-1 col-span-2"><span>Total handed in</span><span>{cur()} {fmt(actualCashCounted, moneyPlaces())}</span></div>
              <div className="flex justify-between text-xs py-0.5 col-span-2"><span>Owed by the attendants</span><span>{cur()} {fmt(expectedShown, moneyPlaces())}</span></div>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-8 mb-4">
            <div>
              <h2 className="font-bold text-sm mb-2 border-b">Gain / loss</h2>
              {gradeGainLoss.map(g => <div key={g.grade} className="flex justify-between text-xs py-0.5"><span>{g.grade}</span><span>{g.gl >= 0 ? '+' : ''}{fmt(g.gl, 2)} L</span></div>)}
              <div className="flex justify-between text-xs py-0.5"><span>Cash short</span><span>{cur()} {fmt(cashShort, moneyPlaces())}</span></div>
            </div>
          </div>
          <div className="mt-8 grid grid-cols-3 gap-8 text-xs">
            <div className="border-t border-black pt-2 text-center">Attendant signature</div>
            <div className="border-t border-black pt-2 text-center">Supervisor signature</div>
            <div className="border-t border-black pt-2 text-center">Manager signature</div>
          </div>
        </div>
      </div>
    </>
      <PartialLoadNotice missing={partial} />
    </>
  );
}
