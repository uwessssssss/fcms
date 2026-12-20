'use client';
import { useSort } from '@/lib/useSort';
import EscapeCloses from '@/components/ui/EscapeCloses';
import { rowOpen } from '@/lib/rowOpen';
import DetailDrawer from '@/components/ui/DetailDrawer';
import { cur } from '@/lib/currency';
import { useCan } from '@/lib/useCan';
import { useStatement, field, num } from '@/lib/useStatement';
import { ApiError, api } from '@/lib/api';
import { useSites } from '@/lib/useSites';
import type { StaffRow } from '@/types/api';
import { businessToday } from '@/lib/dates';
import { FormProblem } from '@/components/ui/Issues';
import React, { useState, useEffect } from 'react';
import { useQueryParam } from '@/lib/useQueryParam';
import Icon from '@/components/ui/AppIcon';
import { useToast } from '@/components/ui/Toast';
import { useAuth } from '@/context/AuthContext';
import { shiftLabelName } from '@/lib/shiftLabel';

interface Short {
  id: string;
  /** The shift it was found in: a shortage opens its shift. */
  shiftId?: string;
  date: string;
  shift: string;
  attendantName: string;
  badge: string;
  nozzle: string;
  expectedAmount: number;
  actualAmount: number;
  shortAmount: number;
  status: 'pending' | 'resolved' | 'written-off';
  /** Carried from the server so a recovery can name what it recovers. */
  shortageId?: string;
  staffId?: string;
  recovered?: number;
  outstanding?: number;
  notes: string;
  site: string;
}

const NOZZLES = ['Pump 1 – Nozzle 1 (AGO)', 'Pump 1 – Nozzle 2 (AGO)', 'Pump 1 – Nozzle 3 (PMS)', 'Pump 1 – Nozzle 4 (PMS)', 'Pump 2 – Nozzle 1 (AGO)', 'Pump 2 – Nozzle 2 (AGO)', 'Pump 2 – Nozzle 3 (PMS)', 'Pump 2 – Nozzle 4 (PMS)'];

/**
 * Shortages, from GET /api/statements/shortages
 *
 * Raised, recovered and still owed. A shortage nobody chased is a wage
 * subsidy, which is why the outstanding column matters more than the raised.
 */
function toShort(r: Record<string, unknown>): Short {
  return {
    // The shortage's own id: two shortages for one person on one day (a day
    // and a night shift) used to share a key and one hid the other.
    id: field(r, 'shortage_id') || field(r, 'date') + field(r, 'employee_no'),
    date: field(r, 'date'),
    shift: shiftLabelName(field(r, 'shift')),
    attendantName: field(r, 'attendant'),
    badge: field(r, 'employee_no'),
    nozzle: field(r, 'nozzles'),
    // The cash the cash-up expected, and what was handed in (drops included);
    // the shortage is the difference. These read the shortage and 0.
    expectedAmount: num(r, 'expected'),
    actualAmount: num(r, 'handed_in'),
    shortAmount: num(r, 'raised'),
    // 'resolved', which is what the badges know. This returned 'recovered' --
    // not a status this screen has -- and a cast hid it from the compiler, so
    // a settled shortage rendered with a badge for nothing.
    status: field(r, 'status').toLowerCase() === 'settled' ? 'resolved' : 'pending',
    shortageId: field(r, 'shortage_id') || undefined,
    shiftId: field(r, 'shift_id') || undefined,
    staffId: field(r, 'staff_id') || undefined,
    recovered: num(r, 'recovered'),
    outstanding: num(r, 'outstanding'),
    notes: field(r, 'reason'),
    site: field(r, 'site'),
  } satisfies Short;
}

const EMPTY_FORM = {
  date: businessToday(),
  shift: 'Day',
  attendantName: '',
  badge: 'ATT-001',
  nozzle: NOZZLES[0],
  expectedAmount: 0,
  actualAmount: 0,
  shortAmount: 0,
  status: 'pending' as Short['status'],
  notes: '',
  site: '',
};

function fmt(n: number) { return `${cur()} ` + n.toLocaleString('en-UG'); }

const STATUS_STYLES: Record<string, { bg: string; color: string }> = {
  pending: { bg: 'color-mix(in srgb, var(--warning) 15%, transparent)', color: 'var(--warning)' },
  resolved: { bg: 'color-mix(in srgb, var(--success) 15%, transparent)', color: 'var(--success)' },
  'written-off': { bg: 'color-mix(in srgb, var(--text-secondary) 15%, transparent)', color: 'var(--text-secondary)' },
};

export default function AttendantShortsContent() {
  const can = useCan();
  // A form's problem stays beside its save button until fixed (FormProblem).
  const [problems, setProblems] = useState<Record<string, string>>({});
  const flagProblem = (k: string, m: string) => setProblems((p) => ({ ...p, [k]: m }));
  const clearProblem = (k: string) => setProblems((p) => { if (!(k in p)) return p; const n = { ...p }; delete n[k]; return n; });
  // The real attendants. This dropdown listed six invented people --
  // "James Okoro (ATT-001)" and so on -- from the template.
  const [ATTENDANTS, setAttendantNames] = useState<string[]>([]);
  useEffect(() => {
    void api
      .get<StaffRow[]>('/api/admin/staff')
      .then((rows) => setAttendantNames(
        rows.filter((r) => r.role.toUpperCase() === 'ATTENDANT' && r.isActive)
            .map((r) => `${r.fullName} (${r.employeeNo})`)))
      .catch(() => undefined);
  }, []);
  const SITES = useSites();
  const { rows: liveRows, loading, error: loadError, reload: reloadShorts } =
    useStatement<Short>('shortages', toShort);

  const { isSiteManager, assignedSite } = useAuth();
  const [shorts, setShorts] = useState<Short[]>([]);

  // ── RECOVERY ──
  // Money an attendant repays against a shortage. The server refuses a
  // recovery larger than what is still owed (OVER_RECOVERY), a salary
  // deduction without a signed acknowledgement, and a write-off by anyone
  // without shortage.write_off -- so this form offers the choices and lets the
  // database say no in its own words.
  const [recovering, setRecovering] = useState<Short | null>(null);
  const [recAmount, setRecAmount] = useState('');
  const [recMethod, setRecMethod] = useState('CASH');
  const [recAck, setRecAck] = useState(false);
  const [recEvidence, setRecEvidence] = useState('');

  const openRecovery = (s0: Short) => {
    setRecovering(s0);
    setRecAmount(String(s0.outstanding ?? ''));
    setRecMethod('CASH');
    setRecAck(false);
    setRecEvidence('');
  };

  const submitRecovery = async () => {
      clearProblem('p0');
    if (!recovering?.staffId) return;
    const amount = Number(recAmount);
    if (!(amount > 0)) { flagProblem('p0', 'Enter the amount recovered'); return; }
    if (amount > (recovering.outstanding ?? 0)) {
      flagProblem('p0', `Only ${(recovering.outstanding ?? 0).toLocaleString()} is still owed`); return;
    }
    if (recMethod === 'SALARY_DEDUCTION' && (!recAck || !recEvidence.trim())) {
      showToast('A salary deduction needs the attendant\'s signed acknowledgement, and a link to it', 'error');
      return;
    }
    try {
      await api.post<unknown>('/api/ops/shortages/recover', {
        staffId: recovering.staffId,
        shortageId: recovering.shortageId ?? null,
        amount,
        method: recMethod,
        acknowledged: recAck,
        evidenceUrl: recEvidence.trim() || null,
      }, {
        // A retried recovery must not dock the same money twice.
        submission: `recovery:${recovering.shortageId ?? recovering.staffId}`,
      });
      setRecovering(null);
      reloadShorts();
      showToast(`${amount.toLocaleString()} recovered from ${recovering.attendantName}`, 'success');
    } catch (e) {
      showToast((e as ApiError).message, 'error');
    }
  };
  // Seeded from the server. Without this the hook fetched, the rows sat in
  // `liveRows`, and the table rendered this array -- which nothing ever filled.
  // The screen was blank while reporting no error at all.
  useEffect(() => setShorts(liveRows), [liveRows]);
  const [siteFilter, setSiteFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  // One attendant's shortages (?attendant=, from their record on Pump attendants).
  const [attendantFilter, setAttendantFilter] = useState('');
  const askedAttendant = useQueryParam('attendant');
  useEffect(() => { if (askedAttendant) setAttendantFilter(askedAttendant); }, [askedAttendant]);
  const [showModal, setShowModal] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState({ ...EMPTY_FORM });
  const { showToast } = useToast();

  const scopedShorts = isSiteManager && assignedSite
    ? shorts.filter((s) => !s.site || s.site === assignedSite)   // the API scopes a station's rows; some carry no site (W1)
    : shorts;

  const filtered = scopedShorts.filter(s => {
    if (attendantFilter && s.badge !== attendantFilter) return false;
    if (!isSiteManager && siteFilter !== 'all' && s.site !== siteFilter) return false;
    if (statusFilter !== 'all' && s.status !== statusFilter) return false;
    if (dateFrom && s.date < dateFrom) return false;
    if (dateTo && s.date > dateTo) return false;
    return true;
  });
  // Sorts by any column with a reader; a row opens its record.
  const sort = useSort(filtered, {
    'Date/Shift': (s) => s.date, Attendant: (s) => s.attendantName, Nozzle: (s) => s.nozzle,
    Expected: (s) => s.expectedAmount, Actual: (s) => s.actualAmount, Short: (s) => s.shortAmount, Status: (s) => s.status,
  });
  const [openRow, setOpenRow] = useState<Short | null>(null);

  const totalShorts = filtered.reduce((sum, s) => sum + s.shortAmount, 0);
  const pendingShorts = filtered.filter(s => s.status === 'pending').reduce((sum, s) => sum + s.shortAmount, 0);
  const resolvedShorts = filtered.filter(s => s.status === 'resolved').reduce((sum, s) => sum + s.shortAmount, 0);

  const openAdd = () => {
    setEditId(null);
    setForm({ ...EMPTY_FORM });
    setShowModal(true);
  };
  const openEdit = (s: Short) => {
    setEditId(s.id);
    const { id, ...rest } = s;
    setForm(rest);
    setShowModal(true);
  };
  /**
   * A shortage cannot be typed in here, and that is the control, not a gap.
   *
   * This form raised a shortage as "expected minus actual" typed by hand. On
   * the server a shortage is tied to exactly one cash-up -- a unique link --
   * because the expected figure has to come from the METERS, not from a
   * number somebody entered. A hand-typed shortage could be raised against
   * anyone, for any amount, twice. Shortages are raised at shift close, where
   * the meters, the tanks and the attendant's declaration meet.
   */
  const handleSave = () => {
    showToast(
      'Shortages are raised at shift close, from the meters against the attendant\'s cash-up — not typed in here. Close the shift to raise one.',
      'error',
    );
    setShowModal(false);
  };
  // Refused, with the reason. This used to change the screen and announce
  // success without reaching the server, so the change vanished on reload.
  const handleDelete = (_id: string) => {
    showToast('A shortage is a debt against a person - it is never deleted. Record a recovery or a write-off instead.', 'error');
  };
  // Refused, with the reason. This used to change the screen and announce
  // success without reaching the server, so the change vanished on reload.
  const updateStatus = (_id: string, _status: Short['status']) => {
    showToast("A shortage's status follows its recoveries. Use Recover rather than changing the label.", 'error');
  };

  const inputCls = 'w-full rounded-xl px-3 py-2.5 text-sm text-foreground outline-none focus:ring-2 focus:ring-[var(--primary)]';
  const inputStyle = { background: 'rgb(var(--overlay-rgb) / 0.05)', border: '1px solid rgb(var(--overlay-rgb) / 0.1)' };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Attendant shorts</h1>
          <p className="text-sm mt-0.5" style={{ color: 'var(--muted-foreground)' }}>Track and manage pump attendant cash shortages</p>
        </div>
        {can('shortage.approve') && (
          <button onClick={openAdd} className="flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold btn-primary">
            <Icon name="PlusIcon" size={16} />Record short
          </button>
        )}
      </div>

      {/* Summary cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {[
          { label: 'Total shorts', value: fmt(totalShorts), icon: 'ExclamationTriangleIcon', color: 'var(--danger)' },
          { label: 'Pending recovery', value: fmt(pendingShorts), icon: 'ClockIcon', color: 'var(--warning)' },
          { label: 'Recovered', value: fmt(resolvedShorts), icon: 'CheckCircleIcon', color: 'var(--success)' },
        ].map(card => (
          <div key={card.label} className="rounded-2xl p-4" style={{ background: 'var(--card)', border: '1px solid var(--border)' }}>
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl flex items-center justify-center" style={{ background: `color-mix(in srgb, ${card.color} 9%, transparent)` }}>
                <Icon name={card.icon} size={20} style={{ color: card.color }} />
              </div>
              <div>
                <p className="text-lg font-bold text-foreground">{card.value}</p>
                <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>{card.label}</p>
              </div>
            </div>
          </div>
        ))}
      </div>

      {attendantFilter && (
        <div className="inline-flex items-center gap-2 text-xs px-3 py-1.5 rounded-lg" data-attendant-filter={attendantFilter}
             style={{ background: 'var(--muted)', color: 'var(--foreground)' }}>
          Showing {scopedShorts.find((x) => x.badge === attendantFilter)?.attendantName ?? attendantFilter}&apos;s shortages
          <button onClick={() => setAttendantFilter('')} className="font-semibold" style={{ color: 'var(--primary)' }}>Show everyone</button>
        </div>
      )}
      {/* Filters */}
      <div className="flex flex-wrap gap-3">
        {isSiteManager && assignedSite ? (
          <span className="px-3 py-2.5 rounded-xl text-sm font-semibold" style={{ background: 'color-mix(in srgb, var(--info-light) 10%, transparent)', color: 'var(--info-light)', border: '1px solid color-mix(in srgb, var(--info-light) 20%, transparent)' }}>
            📍 {assignedSite}
          </span>
        ) : (
          <select className="px-3 py-2.5 rounded-xl text-sm text-foreground outline-none" style={{ background: 'rgb(var(--overlay-rgb) / 0.05)', border: '1px solid rgb(var(--overlay-rgb) / 0.1)' }} value={siteFilter} onChange={e => setSiteFilter(e.target.value)}>
            <option value="all">All sites</option>
            {SITES.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        )}
        <select className="px-3 py-2.5 rounded-xl text-sm text-foreground outline-none" style={{ background: 'rgb(var(--overlay-rgb) / 0.05)', border: '1px solid rgb(var(--overlay-rgb) / 0.1)' }} value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
          <option value="all">All status</option>
          <option value="pending">Pending</option>
          <option value="resolved">Resolved</option>
          <option value="written-off">Written off</option>
        </select>
        <input aria-label="From" type="date" className="px-3 py-2.5 rounded-xl text-sm text-foreground outline-none" style={{ background: 'rgb(var(--overlay-rgb) / 0.05)', border: '1px solid rgb(var(--overlay-rgb) / 0.1)' }} value={dateFrom} onChange={e => setDateFrom(e.target.value)} />
        <input aria-label="To" type="date" className="px-3 py-2.5 rounded-xl text-sm text-foreground outline-none" style={{ background: 'rgb(var(--overlay-rgb) / 0.05)', border: '1px solid rgb(var(--overlay-rgb) / 0.1)' }} value={dateTo} onChange={e => setDateTo(e.target.value)} />
      </div>

      {/* Table */}
      <div className="rounded-2xl overflow-hidden" style={{ background: 'var(--card)', border: '1px solid var(--border)' }}>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border)', background: 'rgb(var(--overlay-rgb) / 0.02)' }}>
                {['Date/Shift', 'Attendant', 'Nozzle', 'Expected', 'Actual', 'Short', 'Status', 'Actions'].map(h => sort.th(h, "px-4 py-3 text-left text-xs font-semibold", { color: 'var(--muted-foreground)' }))}
              </tr>
            </thead>
            <tbody>
              {sort.sorted.map((s, i) => (
                <tr key={s.id} {...rowOpen(() => setOpenRow(s), `Open ${s.attendantName}`)} style={{ borderBottom: i < filtered.length - 1 ? '1px solid rgb(var(--overlay-rgb) / 0.04)' : 'none' }}>
                  <td className="px-4 py-3">
                    <p className="font-semibold text-foreground">{s.date}</p>
                    <p className="text-xs capitalize" style={{ color: 'var(--muted-foreground)' }}>{s.shift}</p>
                  </td>
                  <td className="px-4 py-3">
                    <p className="font-semibold text-foreground">{s.attendantName}</p>
                    <p className="text-xs font-mono" style={{ color: 'var(--muted-foreground)' }}>{s.badge}</p>
                  </td>
                  <td className="px-4 py-3 text-xs" style={{ color: 'var(--muted-foreground)' }}>{s.nozzle}</td>
                  <td className="px-4 py-3 text-foreground">{s.expectedAmount.toLocaleString('en-UG')}</td>
                  <td className="px-4 py-3 text-foreground">{s.actualAmount.toLocaleString('en-UG')}</td>
                  <td className="px-4 py-3 font-bold" style={{ color: 'var(--danger)' }}>{s.shortAmount.toLocaleString('en-UG')}</td>
                  <td className="px-4 py-3">
                    <select value={s.status} onChange={e => updateStatus(s.id, e.target.value as Short['status'])} className="px-2 py-1 rounded-full text-xs font-semibold outline-none cursor-pointer" style={{ ...STATUS_STYLES[s.status], border: 'none' }}>
                      <option value="pending">Pending</option>
                      <option value="resolved">Resolved</option>
                      <option value="written-off">Written off</option>
                    </select>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex gap-2">
                      {can('shortage.approve') && s.status === 'pending' && (s.outstanding ?? 0) > 0 && s.staffId && (
                        <button
                          onClick={() => openRecovery(s)}
                          className="px-2 py-1 rounded-lg text-xs font-semibold"
                          style={{ background: 'color-mix(in srgb, var(--success) 12%, transparent)', color: 'var(--success)' }}
                        >
                          Recover
                        </button>
                      )}
                      {can('shortage.approve') && (<button onClick={() => openEdit(s)} className="p-1.5 rounded-lg" style={{ background: 'rgb(var(--overlay-rgb) / 0.05)' }} aria-label="Edit" title="Edit">
                        <Icon name="PencilIcon" size={14} className="text-foreground" />
                      </button>)}
                      {can('shortage.approve') && (<button onClick={() => handleDelete(s.id)} className="p-1.5 rounded-lg" style={{ background: 'color-mix(in srgb, var(--danger) 10%, transparent)' }} aria-label="Delete" title="Delete">
                        <Icon name="TrashIcon" size={14} style={{ color: 'var(--danger)' }} />
                      </button>)}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {/* A failed load is not "no shorts": it said so, and showed a green tick (audit, 15 Dec 2026). */}
          {loadError && (
            <div className="text-center py-12 px-4" data-load-error>
              <p className="text-sm font-semibold" style={{ color: 'var(--destructive)' }}>Could not load the shorts</p>
              <p className="text-sm mt-1" style={{ color: 'var(--muted-foreground)' }}>{loadError}</p>
              <button type="button" className="btn-secondary mt-3 text-xs" onClick={() => reloadShorts()}>Try again</button>
            </div>
          )}
          {!loadError && loading && filtered.length === 0 && (
            <p className="text-center py-12 text-sm" style={{ color: 'var(--muted-foreground)' }}>Loading the shorts…</p>
          )}
          {!loadError && !loading && filtered.length === 0 && (
            <div className="text-center py-12">
              <Icon name="CheckCircleIcon" size={36} className="mx-auto mb-2" style={{ color: 'var(--success)' }} />
              <p className="text-foreground font-semibold">No shorts recorded</p>
            </div>
          )}
        </div>
      </div>

      {/* Modal */}
      {recovering && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'rgba(0,0,0,0.6)' }}>
          <EscapeCloses onClose={() => setRecovering(null)} />
          <div className="w-full max-w-md rounded-2xl border p-5 space-y-3" style={{ background: 'var(--card)', borderColor: 'var(--border)' }}>
            <div>
              <h2 className="text-base font-semibold text-foreground">Record a recovery</h2>
              <p className="text-xs mt-1" style={{ color: 'var(--muted-foreground)' }}>
                {recovering.attendantName} · {(recovering.outstanding ?? 0).toLocaleString()} still owed
              </p>
            </div>
            <label className="block text-xs">
              <span className="block mb-1" style={{ color: 'var(--muted-foreground)' }}>Amount recovered</span>
              <input type="number" min={0} className="input-field w-full" value={recAmount}
                     onChange={(e) => setRecAmount(e.target.value)} />
            </label>
            <label className="block text-xs">
              <span className="block mb-1" style={{ color: 'var(--muted-foreground)' }}>How</span>
              <select className="input-field w-full" value={recMethod} onChange={(e) => setRecMethod(e.target.value)}>
                <option value="CASH">Paid back in cash</option>
                <option value="SALARY_DEDUCTION">Deducted from wages</option>
                <option value="NEXT_SHIFT_OFFSET">Offset against a later shift</option>
                <option value="WRITE_OFF">Written off (needs authority)</option>
              </select>
            </label>
            {recMethod === 'SALARY_DEDUCTION' && (
              <div className="space-y-2 rounded-lg border p-3" style={{ borderColor: 'var(--border)' }}>
                <label className="flex items-start gap-2 text-xs">
                  <input type="checkbox" checked={recAck} onChange={(e) => setRecAck(e.target.checked)} />
                  <span>The attendant has signed an acknowledgement of this deduction.</span>
                </label>
                <input className="input-field w-full text-xs" placeholder="Link to the signed acknowledgement"
                       value={recEvidence} onChange={(e) => setRecEvidence(e.target.value)} />
              </div>
            )}
            <div className="flex gap-2 pt-1">
              <button onClick={() => setRecovering(null)} className="flex-1 py-2 rounded-xl text-sm"
                      style={{ background: 'var(--muted)', color: 'var(--foreground)' }}>Cancel</button>
              <FormProblem msg={problems.p0} />
              <button onClick={submitRecovery} className="flex-1 py-2 rounded-xl text-sm font-semibold"
                      style={{ background: 'var(--success)', color: '#fff' }}>Record recovery</button>
            </div>
          </div>
        </div>
      )}

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'rgba(0,0,0,0.7)', backdropFilter: 'blur(8px)' }}>
          <EscapeCloses onClose={() => setShowModal(false)} />
          <div className="w-full max-w-lg rounded-2xl p-6 max-h-[90vh] overflow-y-auto" style={{ background: 'var(--card)', border: '1px solid var(--border)' }}>
            <h2 className="text-lg font-bold text-foreground mb-5">{editId ? 'Edit short record' : 'Record short'}</h2>
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--muted-foreground)' }}>Date</label>
                  <input aria-label="Date" type="date" className={inputCls} style={inputStyle} value={form.date} onChange={e => setForm(p => ({ ...p, date: e.target.value }))} />
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--muted-foreground)' }}>Shift</label>
                  <select className={inputCls} style={inputStyle} value={form.shift} onChange={e => setForm(p => ({ ...p, shift: e.target.value }))}>
                    <option value="Day">Day</option>
                    <option value="Mid">Mid</option>
                    <option value="Night">Night</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--muted-foreground)' }}>Attendant</label>
                  <select className={inputCls} style={inputStyle} value={form.attendantName} onChange={e => {
                    const parts = e.target.value.split(' (');
                    setForm(p => ({ ...p, attendantName: parts[0], badge: parts[1]?.replace(')', '') ?? '' }));
                  }}>
                    {ATTENDANTS.map(a => <option key={a} value={a}>{a}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--muted-foreground)' }}>Nozzle</label>
                  <select className={inputCls} style={inputStyle} value={form.nozzle} onChange={e => setForm(p => ({ ...p, nozzle: e.target.value }))}>
                    {NOZZLES.map(n => <option key={n} value={n}>{n}</option>)}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--muted-foreground)' }}>Expected ({cur()})</label>
                  <input aria-label="Expected amount" type="number" className={inputCls} style={inputStyle} value={form.expectedAmount} onChange={e => setForm(p => ({ ...p, expectedAmount: Number(e.target.value) }))} min={0} />
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--muted-foreground)' }}>Actual ({cur()})</label>
                  <input aria-label="Actual amount" type="number" className={inputCls} style={inputStyle} value={form.actualAmount} onChange={e => setForm(p => ({ ...p, actualAmount: Number(e.target.value) }))} min={0} />
                </div>
              </div>
              <div className="p-3 rounded-xl" style={{ background: 'color-mix(in srgb, var(--danger) 8%, transparent)', border: '1px solid color-mix(in srgb, var(--danger) 20%, transparent)' }}>
                <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>Calculated short</p>
                <p className="text-xl font-bold" style={{ color: 'var(--danger)' }}>{cur()} {Math.max(0, form.expectedAmount - form.actualAmount).toLocaleString('en-UG')}</p>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--muted-foreground)' }}>Site</label>
                  {isSiteManager && assignedSite ? (
                    <div className={inputCls} style={{ ...inputStyle, color: 'var(--info-light)', fontWeight: 600 }}>
                      {assignedSite}
                    </div>
                  ) : (
                    <select className={inputCls} style={inputStyle} value={form.site} onChange={e => setForm(p => ({ ...p, site: e.target.value }))}>
                      {SITES.map(s => <option key={s} value={s}>{s}</option>)}
                    </select>
                  )}
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--muted-foreground)' }}>Status</label>
                  <select className={inputCls} style={inputStyle} value={form.status} onChange={e => setForm(p => ({ ...p, status: e.target.value as Short['status'] }))}>
                    <option value="pending">Pending</option>
                    <option value="resolved">Resolved</option>
                    <option value="written-off">Written off</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--muted-foreground)' }}>Notes</label>
                <textarea className={inputCls} style={inputStyle} rows={2} value={form.notes} onChange={e => setForm(p => ({ ...p, notes: e.target.value }))} placeholder="Additional notes..." />
              </div>
            </div>
            <div className="flex gap-3 mt-6">
              <button onClick={() => setShowModal(false)} className="flex-1 py-2.5 rounded-xl text-sm font-semibold" style={{ background: 'rgb(var(--overlay-rgb) / 0.05)', color: 'var(--muted-foreground)' }}>Cancel</button>
              <button onClick={handleSave} className="flex-1 py-2.5 rounded-xl text-sm font-semibold btn-primary">Save</button>
            </div>
          </div>
        </div>
      )}
      {openRow && (
        <DetailDrawer title={String(openRow.attendantName)} onClose={() => setOpenRow(null)}
          fields={[
            ['Attendant', `${openRow.attendantName} (${openRow.badge})`], ['Date', openRow.date], ['Shift', openRow.shift], ['Site', openRow.site],
            ['Nozzles', openRow.nozzle], ['Cash expected', `${cur()} ${Number(openRow.expectedAmount).toLocaleString()}`],
            ['Cash handed in', `${cur()} ${Number(openRow.actualAmount).toLocaleString()}`], ['Short', `${cur()} ${Number(openRow.shortAmount).toLocaleString()}`],
            ['Recovered', `${cur()} ${Number(openRow.recovered ?? 0).toLocaleString()}`], ['Still owed', `${cur()} ${Number(openRow.outstanding ?? openRow.shortAmount).toLocaleString()}`],
            ['Status', openRow.status], ['Why', openRow.notes],
          ]}>
          <div className="flex flex-wrap gap-3 text-xs font-semibold">
            {openRow.shiftId && (
              <a href={`/shift-closure/reports?shift=${openRow.shiftId}`} style={{ color: 'var(--primary)' }} data-short-shift="">
                Open the shift: its meters, dips and cash
              </a>
            )}
            <button type="button" style={{ color: 'var(--primary)' }}
                    onClick={() => { setAttendantFilter(openRow.badge); setOpenRow(null); }}>
              All of {openRow.attendantName}&apos;s shortages
            </button>
          </div>
        </DetailDrawer>
      )}
    </div>
  );
}
