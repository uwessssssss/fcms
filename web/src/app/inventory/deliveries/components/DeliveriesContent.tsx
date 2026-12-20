'use client';
import { useSort } from '@/lib/useSort';
import EscapeCloses from '@/components/ui/EscapeCloses';
import DetailDrawer from '@/components/ui/DetailDrawer';
import { rowOpen } from '@/lib/rowOpen';
import { useQueryParam } from '@/lib/useQueryParam';
import { cur, moneyPlaces } from '@/lib/currency';
import { useCan } from '@/lib/useCan';
import { useStatement, field, num } from '@/lib/useStatement';
import type { ShiftSummary, TankInventoryRow, TransporterChoice } from '@/types/api';
import Term from '@/components/ui/Term';
import TruckStatement from './TruckStatement';
import { api, ApiError } from '@/lib/api';
import { useToast } from '@/components/ui/Toast';
import { useSites } from '@/lib/useSites';
import { businessToday } from '@/lib/dates';
import { FormProblem, IssueSummary } from '@/components/ui/Issues';
import { Checker } from '@/lib/checks';
import React, { useState, useEffect, useMemo } from 'react';
import Icon from '@/components/ui/AppIcon';
import { useAuth } from '@/context/AuthContext';
import { litresShort } from '@/lib/format';

interface Delivery {
  /** One row a tank: a delivery of two fuels is two rows, each its own key. */
  id: string;
  /** The delivery the row belongs to: what a link (?delivery=) names. */
  deliveryId: string;
  site: string;
  supplier: string;
  grade: string;
  gradeColor: string;
  costPricePerLitre: number;
  driverName: string;
  vehicleReg: string;
  deliveryDate: string;
  dipsBefore: number;
  dipsAfter: number;
  /** Into the tank: dip after - dip before + sold during the offload. */
  intoTank: number;
  /** The delivery note's quantity at 20 C: what the supplier bills. */
  invoiceQty: number;
  /** Sold from this tank while the truck offloaded. */
  soldDuring: number;
  transporter: string;
  /** (840) The transporter from the company's list. */
  transporterId: string;
  gainLoss: number;
  notes?: string;
  /** As printed on the note. What the supplier's invoice is matched against. */
  deliveryNoteNo?: string;
  /** Ticked only by someone who checked every seal. Unticked is flagged. */
  sealsIntact?: boolean;
  sealNumbers?: string;
  /** (1160) AWAITING a manager's approval, APPROVED, or empty before it is received. */
  approval?: string;
  approvedBy?: string;
  /** Who dipped it in: they cannot approve it. */
  receivedBy?: string;
}

const GRADES = [
  { label: 'AGO (Diesel)', color: 'var(--warning)' },
  { label: 'PMS (Petrol)', color: 'var(--success)' },
  { label: 'Super PMS', color: 'var(--violet)' },
  { label: 'Kerosene', color: 'var(--info)' },
];

// Served by the statements registry: GET /api/statements/deliveries
//
// This screen's content is a statement the server already produces --
// same query, same columns, same totals, already validated against the
// schema. Wiring it here rather than adding a fifth endpoint that would
// drift from the statement showing the same figures.
const GRADE_COLOUR: Record<string, string> = {
  PMS: 'var(--primary)', AGO: 'var(--warning)', IK: 'var(--info-light)', LPG: 'var(--status-maintenance)',
};

/**
 * Deliveries, from GET /api/statements/deliveries
 *
 * What the note said against what the dips found. A shortfall on delivery is
 * the cheapest loss to prove and the easiest to miss.
 */
function toDelivery(r: Record<string, unknown>): Delivery {
  const grade = field(r, 'tank').split('-').pop() ?? '';
  return {
    // Keyed by delivery and tank: a two-fuel delivery's rows shared one key,
    // so a sort could not move them and the second opened the first's figures.
    id: `${field(r, 'delivery_id') || field(r, 'note') + field(r, 'date')}:${field(r, 'tank')}`,
    deliveryId: field(r, 'delivery_id'),
    site: field(r, 'site'),
    supplier: field(r, 'supplier'),
    grade,
    gradeColor: GRADE_COLOUR[grade] ?? 'var(--muted-foreground)',
    // The cost the load was received at, and the two dips that prove it --
    // all on record; they were shown as 0.
    costPricePerLitre: num(r, 'cost_per_litre'),
    driverName: field(r, 'driver'),
    vehicleReg: field(r, 'truck'),
    deliveryDate: field(r, 'date').slice(0, 10),
    dipsBefore: num(r, 'dip_before'),
    dipsAfter: num(r, 'dip_after'),
    intoTank: num(r, 'received'),
    soldDuring: 0,
    transporter: '',
    transporterId: '',
    invoiceQty: num(r, 'on_note'),
    // Negative means the truck brought less than the note claimed, which is
    // the whole reason this screen exists.
    gainLoss: num(r, 'variance'),
    notes: field(r, 'status'),
    approval: field(r, 'approval'),
    approvedBy: field(r, 'approved_by'),
    receivedBy: field(r, 'received_by'),
  } satisfies Delivery;
}

const EMPTY_DELIVERY: Omit<Delivery, 'id' | 'deliveryId'> = {
  site: '', supplier: '', grade: 'AGO (Diesel)', gradeColor: 'var(--warning)',
  costPricePerLitre: 0, driverName: '', vehicleReg: '', deliveryDate: businessToday(),
  dipsBefore: 0, dipsAfter: 0, intoTank: 0, invoiceQty: 0, soldDuring: 0, transporter: '', transporterId: '', gainLoss: 0, notes: '',
  // Seals start UNTICKED. Defaulting to intact would assert an inspection
  // nobody made; unticked, the delivery is recorded for a manager to review.
  deliveryNoteNo: '', sealsIntact: false, sealNumbers: '',
};

function fmt(n: number, dec = 0) { return n.toLocaleString('en-UG', { minimumFractionDigits: dec, maximumFractionDigits: dec }); }

export default function DeliveriesContent() {
  const can = useCan();
  // A form's problem stays beside its save button until fixed (FormProblem).
  const [problems, setProblems] = useState<Record<string, string>>({});
  const flagProblem = (k: string, m: string) => setProblems((p) => ({ ...p, [k]: m }));
  const clearProblem = (k: string) => setProblems((p) => { if (!(k in p)) return p; const n = { ...p }; delete n[k]; return n; });
  const SITES = useSites();
  const { showToast } = useToast();
  // The period, read by the loader below: declared before it.
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const { rows: liveRows, loading, error: loadError, reload: reloadDeliveries } =
    // The period goes to the server (the last 30 days unless asked); the dates
    // used to filter only this month's rows.
    useStatement<Delivery>('deliveries', toDelivery, { from: dateFrom || undefined, to: dateTo || undefined });

  const { isSiteManager, assignedSite, user } = useAuth();
  // (1160) A manager approves a received truck; never the person who dipped it in.
  const [approvalNote, setApprovalNote] = useState('');
  const [approving, setApproving] = useState(false);
  const approve = async (deliveryId: string) => {
    setApproving(true);
    try {
      await api.post<unknown>(`/api/deliveries/${deliveryId}/approve`, { note: approvalNote.trim() || null });
      showToast('Delivery approved', 'success');
      setApprovalNote('');
      reloadDeliveries();
    } catch (e) {
      showToast((e as ApiError).message, 'error');
    } finally {
      setApproving(false);
    }
  };
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  // The company's own suppliers. Six Ugandan names were typed into this screen
  // and none was ever sent: deliveries recorded no supplier at all.
  const [suppliers, setSuppliers] = useState<{ id: string; name: string }[]>([]);
  // (840) Transporters are a list: one name per company, so a debt has one debtor.
  const [transporters, setTransporters] = useState<TransporterChoice[]>([]);
  const [newTransporter, setNewTransporter] = useState('');
  useEffect(() => {
    void api.get<TransporterChoice[]>('/api/deliveries/transporters').then(setTransporters).catch(() => setTransporters([]));
  }, []);
  const addTransporter = async () => {
    const name = newTransporter.trim();
    if (name.length < 2) { showToast('Give the transporter\'s name, as on its papers', 'error'); return; }
    try {
      const t = await api.post<TransporterChoice>('/api/deliveries/transporters', { name, phone: null });
      setTransporters((list) => (list.some((x) => x.id === t.id) ? list : [...list, t].sort((a, b) => a.name.localeCompare(b.name))));
      setForm((f) => ({ ...f, transporterId: t.id, transporter: t.name }));
      setNewTransporter('');
      showToast(t.name.toLowerCase() === name.toLowerCase() ? `${t.name} chosen` : `${t.name} was already on the list: chosen`, 'success');
    } catch (e) {
      showToast((e as ApiError).message, 'error');
    }
  };
  useEffect(() => {
    void api.get<{ id: string; name: string }[]>('/api/deliveries/suppliers').then(setSuppliers).catch(() => setSuppliers([]));
  }, []);
  // Seeded from the server. Without this the hook fetched, the rows sat in
  // `liveRows`, and the table rendered this array -- which nothing ever filled.
  // The screen was blank while reporting no error at all.
  useEffect(() => setDeliveries(liveRows), [liveRows]);
  // The delivery a row or a link (an alert) opens.
  const [openId, setOpenId] = useState<string | null>(null);
  const askedFor = useQueryParam('delivery');
  // A link to an older record carries its date: start the period there.
  const askedFrom = useQueryParam('from');
  useEffect(() => { if (askedFrom) setDateFrom(askedFrom); }, [askedFrom]);
  // Two views of the same trucks: each delivery, and each truck's gains and losses.
  const askedTab = useQueryParam('tab');
  const [tab, setTab] = useState<'deliveries' | 'trucks'>('deliveries');
  useEffect(() => { if (askedTab === 'trucks') setTab('trucks'); }, [askedTab]);
  // A link names the delivery: open its first row once the rows are in.
  useEffect(() => {
    if (!askedFor) return;
    const hit = deliveries.find((d) => d.deliveryId === askedFor);
    if (hit) setOpenId(hit.id);
  }, [askedFor, deliveries]);
  const opened = openId ? deliveries.find((d) => d.id === openId) ?? null : null;
  const [siteFilter, setSiteFilter] = useState('all');
  const [gradeFilter, setGradeFilter] = useState('all');
  const [showModal, setShowModal] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState<Omit<Delivery, 'id' | 'deliveryId'>>({
    ...EMPTY_DELIVERY,
    site: (isSiteManager && assignedSite) ? assignedSite : EMPTY_DELIVERY.site,
  });

  // Site managers only see their own site's deliveries
  const scopedDeliveries = isSiteManager && assignedSite
    ? deliveries.filter((d) => !d.site || d.site === assignedSite)   // the API scopes a station's rows; some carry no site (W1)
    : deliveries;

  const filtered = scopedDeliveries.filter(d => {
    if (!isSiteManager && siteFilter !== 'all' && d.site !== siteFilter) return false;
    if (gradeFilter !== 'all' && d.grade !== gradeFilter) return false;
    if (dateFrom && d.deliveryDate < dateFrom) return false;
    if (dateTo && d.deliveryDate > dateTo) return false;
    return true;
  });
  const sort = useSort(filtered, {
    Date: (d) => d.deliveryDate, Site: (d) => d.site, Supplier: (d) => d.supplier, Grade: (d) => d.grade,
    'Driver / Vehicle': (d) => d.driverName, 'Cost/L': (d) => d.costPricePerLitre, 'Dips before': (d) => d.dipsBefore,
    'Dips after': (d) => d.dipsAfter, 'Into tank': (d) => d.intoTank, 'Qty @ 20°C': (d) => d.invoiceQty, 'Gain/Loss': (d) => d.gainLoss,
  });

  // What does not add up on the delivery being received -- shown as it is typed.
  const deliveryIssues = useMemo(() => {
    const c = new Checker();
    const received = form.dipsAfter - form.dipsBefore + (form.soldDuring || 0);
    if (form.soldDuring < 0) c.error('sold', 'Litres sold during the offload cannot be negative');
    if (form.dipsAfter > 0 && !(form.dipsAfter > form.dipsBefore)) c.error('dips', `The after dip (${form.dipsAfter.toLocaleString()} L) must be higher than the before dip (${form.dipsBefore.toLocaleString()} L)`);
    if (!(form.invoiceQty > 0)) c.error('invoice', 'The quantity at 20°C on the delivery note is needed');
    if (received > 0 && form.invoiceQty > 0) {
      const gap = received - form.invoiceQty;
      if (gap < -0.5 && !form.transporterId)
        c.error('transporter', `${Math.abs(Math.round(gap)).toLocaleString()} L short: choose the transporter, who owes it`);
      if (Math.abs(gap) > Math.max(20, form.invoiceQty * 0.005))
        c.warn('dips', `${Math.abs(Math.round(gap)).toLocaleString()} L ${gap < 0 ? 'short' : 'over'} against the note (${form.invoiceQty.toLocaleString()} L at 20°C) - re-dip before saving if that looks wrong`);
    }
    if (form.sealsIntact === false) c.warn('seals', 'Seals not intact - record the seal numbers and keep photos before discharging');
    if (!(form.costPricePerLitre > 0)) c.warn('cost', 'No cost per litre - the stock will be costed at zero until it is entered');
    return c.issues;
  }, [form]);

  const totalVolume = filtered.reduce((s, d) => s + d.intoTank, 0);
  const totalGainLoss = filtered.reduce((s, d) => s + d.gainLoss, 0);
  // What was paid: the note's quantity at 20°C (810); gain litres came in free.
  const totalCost = filtered.reduce((s, d) => s + d.invoiceQty * d.costPricePerLitre, 0);

  const openAdd = () => {
    setEditId(null);
    setForm({
      ...EMPTY_DELIVERY,
      site: (isSiteManager && assignedSite) ? assignedSite : EMPTY_DELIVERY.site,
    });
    setShowModal(true);
  };

  const openEdit = (d: Delivery) => {
    setEditId(d.id);
    const { id, ...rest } = d;
    setForm(rest);
    setShowModal(true);
  };

  /**
   * Book a delivery in and receive it: two server calls, because they are two
   * events -- the note arriving, and the fuel going into the tank with a dip
   * either side.
   *
   * The dips are LITRES, and the received figure is after minus before. That
   * is what a shortfall claim against a transporter rests on, which is why the
   * server stopped converting millimetres through a straight-line chart.
   *
   * SEALS are whatever the receiver ticked. The box starts unticked, so a
   * delivery nobody inspected is recorded as seals-not-confirmed and flagged,
   * rather than asserting an inspection that never happened.
   */
  const handleSave = async () => {
      clearProblem('p0');
    if (editId) {
      flagProblem('p0', 'A received delivery is in the ledger and is not edited'); return;
    }
    if (!form.deliveryNoteNo?.trim()) {
      showToast('Enter the delivery note number as printed — the supplier\'s invoice is matched against it', 'error');
      return;
    }
    if (!(form.dipsBefore > 0) || !(form.dipsAfter > 0) || form.dipsAfter <= form.dipsBefore) {
      flagProblem('p0', 'Dip the tank before and after, in litres — the after dip must be higher'); return;
    }
    try {
      const current = await api.get<ShiftSummary | undefined>('/api/shifts/current');
      if (!current) {
        showToast('A delivery is received during an open shift — its dips are part of that shift\'s reconciliation', 'error');
        return;
      }
      const tanks = await api.get<TankInventoryRow[]>('/api/v1/inventory/tanks');
      const code = (form.grade.match(/\b(PMS|AGO|IK|LPG)\b/i)?.[1] ?? form.grade).toUpperCase();
      const tank = tanks.find((t) => t.gradeCode === code);
      if (!tank) { flagProblem('p0', `No ${code} tank at this site`); return; }

      const created = await api.post<{ deliveryId: string }>('/api/deliveries', {
        supplierId: form.supplier || null,   // the supplier's id, from the company's list
        // The number printed on the note, required above.
        deliveryNoteNo: form.deliveryNoteNo.trim(),
        invoiceNo: null, depot: null, transporter: form.transporter.trim() || null, transporterId: form.transporterId || null,
        truckReg: form.vehicleReg || null, driverName: form.driverName || null,
        sealNumbers: (form.sealNumbers ?? '').split(/[,\s]+/).map((x) => x.trim()).filter(Boolean),
        lines: [{ tankId: tank.id, loadedLitres: form.invoiceQty, unitCost: form.costPricePerLitre > 0 ? form.costPricePerLitre : null }],
      }, { idempotencyKey: `delivery-${form.deliveryNoteNo?.trim()}` });

      await api.post<unknown>(`/api/deliveries/${created.deliveryId}/receive?shiftId=${current.id}`, {
        // What the person receiving the truck asserted -- never assumed.
        sealsIntact: form.sealsIntact === true,
        sealPhotoUrl: null,
        lines: [{ tankId: tank.id, litresBefore: form.dipsBefore, litresAfter: form.dipsAfter, rejectedLitres: 0, rejectionReason: null, soldDuringLitres: form.soldDuring || 0 }],
      });

      reloadDeliveries();
      setShowModal(false);
      const received = form.dipsAfter - form.dipsBefore + (form.soldDuring || 0);
      const diff = received - form.invoiceQty;
      showToast(
        `${received.toLocaleString()} L into the tank against ${form.invoiceQty.toLocaleString()} L at 20°C on the note` +
          (Math.abs(diff) >= 1 ? (diff > 0 ? ` — a gain of ${diff.toLocaleString()} L, into stock free` : ` — ${Math.abs(diff).toLocaleString()} L short, owed by ${form.transporter.trim() || 'the transporter'}`) : ''),
        Math.abs(diff) >= 1 && diff < 0 ? 'error' : 'success',
      );
    } catch (e) {
      showToast((e as ApiError).message, 'error');
    }
  };

  const handleDelete = (id: string) => setDeliveries(prev => prev.filter(d => d.id !== id));

  const updateForm = (field: keyof typeof form, value: string | number) => {
    setForm(prev => ({ ...prev, [field]: value }));
  };

  return (
    <div className="space-y-6">
      {/* Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ backgroundColor: 'rgba(0,0,0,0.7)' }}>
          <EscapeCloses onClose={() => setShowModal(false)} />
          <div className="rounded-2xl border w-full max-w-2xl max-h-[90vh] overflow-y-auto" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
            <div className="px-6 py-4 border-b flex items-center justify-between sticky top-0" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--card)' }}>
              <h3 className="text-base font-bold text-foreground">{editId ? 'Edit delivery' : 'Record new delivery'}</h3>
              <button onClick={() => setShowModal(false)} className="p-1.5 rounded-lg hover:bg-muted" aria-label="Close" title="Close">
                <Icon name="XMarkIcon" size={16} style={{ color: 'var(--muted-foreground)' } as React.CSSProperties} />
              </button>
            </div>
            <div className="p-6 space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="text-xs font-medium mb-1.5 block" style={{ color: 'var(--muted-foreground)' }}>Site</label>
                  {isSiteManager && assignedSite ? (
                    <div className="input-field py-2 px-3 text-sm w-full rounded-lg font-semibold" style={{ color: 'var(--info-light)', background: 'color-mix(in srgb, var(--info-light) 8%, transparent)', border: '1px solid color-mix(in srgb, var(--info-light) 20%, transparent)' }}>
                      {assignedSite}
                    </div>
                  ) : (
                    <select value={form.site} onChange={e => updateForm('site', e.target.value)} className="input-field py-2 px-3 text-sm w-full rounded-lg">
                      {SITES.map(s => <option key={s} value={s}>{s}</option>)}
                    </select>
                  )}
                </div>
                <div>
                  <label className="text-xs font-medium mb-1.5 block" style={{ color: 'var(--muted-foreground)' }}>Delivery date</label>
                  <input aria-label="Delivery date" type="date" value={form.deliveryDate} onChange={e => updateForm('deliveryDate', e.target.value)} className="input-field py-2 px-3 text-sm w-full rounded-lg" />
                </div>
                <div>
                  <label className="text-xs font-medium mb-1.5 block" style={{ color: 'var(--muted-foreground)' }}>Supplier</label>
                  <select value={form.supplier} onChange={e => updateForm('supplier', e.target.value)} className="input-field py-2 px-3 text-sm w-full rounded-lg">
                    <option value="">Choose the supplier</option>
                    {suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="text-xs font-medium mb-1.5 block" style={{ color: 'var(--muted-foreground)' }}>Fuel grade</label>
                  <select value={form.grade} onChange={e => updateForm('grade', e.target.value)} className="input-field py-2 px-3 text-sm w-full rounded-lg">
                    {GRADES.map(g => <option key={g.label} value={g.label}>{g.label}</option>)}
                  </select>
                </div>
                <div>
                  <label className="text-xs font-medium mb-1.5 block" style={{ color: 'var(--muted-foreground)' }}>Cost Price ({cur()}/Litre)</label>
                  <input type="number" value={form.costPricePerLitre || ''} onChange={e => updateForm('costPricePerLitre', Number(e.target.value))} className="input-field py-2 px-3 text-sm w-full rounded-lg font-mono-nums" placeholder="e.g. 4200" min="0" />
                </div>
                <div>
                  <label className="text-xs font-medium mb-1.5 block" style={{ color: 'var(--muted-foreground)' }}>Driver name</label>
                  <input type="text" value={form.driverName} onChange={e => updateForm('driverName', e.target.value)} className="input-field py-2 px-3 text-sm w-full rounded-lg" placeholder="e.g. J. Kamau" />
                </div>
                <div>
                  <label className="text-xs font-medium mb-1.5 block" style={{ color: 'var(--muted-foreground)' }}>Vehicle Reg.</label>
                  <input type="text" value={form.vehicleReg} onChange={e => updateForm('vehicleReg', e.target.value)} className="input-field py-2 px-3 text-sm w-full rounded-lg" placeholder="e.g. UAX 123K" />
                </div>
                <div>
                  <label className="text-xs font-medium mb-1.5 block" style={{ color: 'var(--muted-foreground)' }}>Delivery Note No.</label>
                  <input type="text" value={form.deliveryNoteNo ?? ''} placeholder="As printed on the note"
                         onChange={e => setForm(f => ({ ...f, deliveryNoteNo: e.target.value }))}
                         className="input-field py-2 px-3 text-sm w-full rounded-lg" />
                </div>
                <div>
                  <label className="text-xs font-medium mb-1.5 block" style={{ color: 'var(--muted-foreground)' }}>Seal numbers</label>
                  <input type="text" value={form.sealNumbers ?? ''} placeholder="e.g. 004512, 004513"
                         onChange={e => setForm(f => ({ ...f, sealNumbers: e.target.value }))}
                         className="input-field py-2 px-3 text-sm w-full rounded-lg" />
                </div>
                <div className="col-span-full">
                  <label className="flex items-start gap-2 text-xs">
                    <input type="checkbox" checked={form.sealsIntact === true}
                           onChange={e => setForm(f => ({ ...f, sealsIntact: e.target.checked }))} />
                    <span>
                      I checked every seal on the truck and they were intact. Leave this unticked if
                      any seal was broken, missing, or not checked — the delivery is then flagged for a manager.
                    </span>
                  </label>
                </div>
                <div>
                  <label className="text-xs font-medium mb-1.5 block" style={{ color: 'var(--muted-foreground)' }}>Transporter</label>
                  <select value={form.transporterId} aria-label="Transporter"
                          onChange={e => { const t = transporters.find((x) => x.id === e.target.value); setForm((f) => ({ ...f, transporterId: e.target.value, transporter: t?.name ?? '' })); }}
                          className="input-field py-2 px-3 text-sm w-full rounded-lg">
                    <option value="">Choose who owns the truck</option>
                    {transporters.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                  <div className="flex gap-2 mt-1.5">
                    <input type="text" value={newTransporter} onChange={e => setNewTransporter(e.target.value)}
                           onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void addTransporter(); } }}
                           className="input-field py-1.5 px-3 text-xs flex-1 rounded-lg" placeholder="Not on the list? Its name" aria-label="New transporter" />
                    <button type="button" onClick={() => void addTransporter()} className="px-3 py-1.5 rounded-lg text-xs font-semibold"
                            style={{ background: 'var(--muted)', color: 'var(--foreground)' }}>Add</button>
                  </div>
                </div>
                <div>
                  <label className="text-xs font-medium mb-1.5 block" style={{ color: 'var(--muted-foreground)' }}>Quantity at 20°C (delivery note)</label>
                  <input type="number" value={form.invoiceQty || ''} onChange={e => updateForm('invoiceQty', Number(e.target.value))} className="input-field py-2 px-3 text-sm w-full rounded-lg font-mono-nums" placeholder="Litres at 20°C, as printed" min="0" />
                </div>
                <div>
                  <label className="text-xs font-medium mb-1.5 block" style={{ color: 'var(--muted-foreground)' }}><Term k="dip">Dip</Term> before offloading (L)</label>
                  <input type="number" value={form.dipsBefore || ''} onChange={e => updateForm('dipsBefore', Number(e.target.value))} className="input-field py-2 px-3 text-sm w-full rounded-lg font-mono-nums" placeholder="Tank level before" min="0" />
                </div>
                <div>
                  <label className="text-xs font-medium mb-1.5 block" style={{ color: 'var(--muted-foreground)' }}>Dip after offloading (L)</label>
                  <input type="number" value={form.dipsAfter || ''} onChange={e => updateForm('dipsAfter', Number(e.target.value))} className="input-field py-2 px-3 text-sm w-full rounded-lg font-mono-nums" placeholder="Tank level after" min="0" />
                </div>
                <div>
                  <label className="text-xs font-medium mb-1.5 block" style={{ color: 'var(--muted-foreground)' }}>Sold from this tank during the offload (L)</label>
                  <input type="number" value={form.soldDuring || ''} onChange={e => updateForm('soldDuring', Number(e.target.value))} className="input-field py-2 px-3 text-sm w-full rounded-lg font-mono-nums" placeholder="0 if its pumps were stopped" min="0" />
                </div>
                <div>
                  <label className="text-xs font-medium mb-1.5 block" style={{ color: 'var(--muted-foreground)' }}>Notes</label>
                  <input type="text" value={form.notes || ''} onChange={e => updateForm('notes', e.target.value)} className="input-field py-2 px-3 text-sm w-full rounded-lg" placeholder="Optional notes" />
                </div>
              </div>
              {/* The truck by the company's rule (810), as it is typed. */}
              {form.invoiceQty > 0 && form.dipsAfter > form.dipsBefore && (() => {
                const into = form.dipsAfter - form.dipsBefore + (form.soldDuring || 0);
                const gap = Math.round((into - form.invoiceQty) * 100) / 100;
                const gain = gap > 0, loss = gap < 0;
                const tone = loss ? 'var(--danger)' : gain ? 'var(--success)' : 'var(--foreground)';
                return (
                  <div className="p-3 rounded-lg border space-y-1" data-truck-result={loss ? 'loss' : gain ? 'gain' : 'even'}
                       style={{ borderColor: 'var(--border)', background: 'var(--muted)' }}>
                    <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
                      Into the tank: {fmt(form.dipsAfter)} - {fmt(form.dipsBefore)}{form.soldDuring ? ` + ${fmt(form.soldDuring)} sold` : ''} = <span className="font-semibold text-foreground">{fmt(into, 1)} L</span>, against {fmt(form.invoiceQty)} L at 20°C
                    </p>
                    <p className="text-sm font-semibold" style={{ color: tone }}>
                      {gain ? `Gain of ${fmt(gap, 1)} L` : loss ? `Loss of ${fmt(-gap, 1)} L` : 'No gain or loss'}
                    </p>
                    <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
                      {gain
                        ? `The supplier is paid for ${fmt(form.invoiceQty)} L; all ${fmt(into, 1)} L go into stock, the ${fmt(gap, 1)} L gain at no cost.`
                        : loss
                          ? `Stock takes the ${fmt(into, 1)} L that went in. The supplier is still owed ${fmt(form.invoiceQty)} L; ${form.transporter.trim() || 'the transporter'} owes the ${fmt(-gap, 1)} L${form.costPricePerLitre > 0 ? `, ${cur()} ${fmt(-gap * form.costPricePerLitre, moneyPlaces())} at cost` : ''}.`
                          : 'The supplier is paid for what went in.'}
                    </p>
                  </div>
                );
              })()}
            </div>
            <div className="px-6 py-4 border-t flex gap-3 justify-end" style={{ borderColor: 'var(--border)' }}>
              <button onClick={() => setShowModal(false)} className="px-4 py-2 rounded-xl text-sm font-medium border" style={{ borderColor: 'var(--border)', color: 'var(--foreground)' }}>Cancel</button>
              <IssueSummary issues={deliveryIssues} tried={!!problems.p0} />
              <FormProblem msg={problems.p0} />
              <button onClick={handleSave} className="btn-primary px-4 py-2 rounded-xl text-sm font-bold">
                {editId ? 'Save changes' : 'Record delivery'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Fuel deliveries</h1>
          <p className="text-sm mt-1" style={{ color: 'var(--muted-foreground)' }}>Each truck: its quantity at 20°C, the dips either side, and its gain or loss</p>
        </div>
        {can('delivery.receive') && (
          <button onClick={openAdd} className="btn-primary flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors">
            <Icon name="PlusIcon" size={16} />Record delivery
          </button>
        )}
      </div>

      <div className="flex gap-2" role="tablist">
        {([['deliveries', 'Deliveries'], ['trucks', 'Truck statement']] as const).map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold"
                  style={{ background: tab === k ? 'var(--primary)' : 'var(--muted)', color: tab === k ? 'var(--primary-foreground)' : 'var(--foreground)' }}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'trucks' && <TruckStatement />}

      <div className="space-y-6" hidden={tab === 'trucks'}>
      {/* Summary cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: 'Total deliveries', value: String(filtered.length), icon: 'TruckIcon', color: 'var(--primary)' },
          { label: 'Volume received', value: litresShort(totalVolume), icon: 'BeakerIcon', color: 'var(--info)' },
          { label: 'Total cost', value: `${cur()} ${fmt(totalCost / 1000000, 1)}M`, icon: 'BanknotesIcon', color: 'var(--warning)' },
          { label: 'Net gain/loss', value: `${totalGainLoss >= 0 ? '+' : ''}${fmt(totalGainLoss)} L`, icon: totalGainLoss >= 0 ? 'ArrowTrendingUpIcon' : 'ArrowTrendingDownIcon', color: totalGainLoss >= 0 ? 'var(--success)' : 'var(--danger)' },
        ].map(card => (
          <div key={card.label} className="rounded-xl p-4 border" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
            <div className="flex items-center gap-2 mb-2">
              <div className="w-8 h-8 rounded-lg flex items-center justify-center" style={{ backgroundColor: `color-mix(in srgb, ${card.color} 13%, transparent)` }}>
                <Icon name={card.icon as Parameters<typeof Icon>[0]['name']} size={16} style={{ color: card.color } as React.CSSProperties} />
              </div>
              <span className="text-xs font-medium" style={{ color: 'var(--muted-foreground)' }}>{card.label}</span>
            </div>
            <p className="text-2xl font-bold font-mono-nums text-foreground">{card.value}</p>
          </div>
        ))}
      </div>

      {/* Filters */}
      <div className="rounded-xl border p-4 flex flex-wrap items-center gap-3" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
        <Icon name="FunnelIcon" size={15} style={{ color: 'var(--muted-foreground)' } as React.CSSProperties} />
        {/* Site filter — head office only */}
        {!isSiteManager && (
          <select value={siteFilter} onChange={e => setSiteFilter(e.target.value)} className="input-field py-1.5 px-3 text-sm rounded-lg">
            <option value="all">All sites</option>
            {SITES.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        )}
        {isSiteManager && assignedSite && (
          <span className="px-3 py-1.5 rounded-lg text-xs font-semibold" style={{ background: 'color-mix(in srgb, var(--info-light) 10%, transparent)', color: 'var(--info-light)', border: '1px solid color-mix(in srgb, var(--info-light) 20%, transparent)' }}>
            📍 {assignedSite}
          </span>
        )}
        <select value={gradeFilter} onChange={e => setGradeFilter(e.target.value)} className="input-field py-1.5 px-3 text-sm rounded-lg">
          <option value="all">All grades</option>
          {GRADES.map(g => <option key={g.label} value={g.label}>{g.label}</option>)}
        </select>
        <div className="flex items-center gap-2">
          <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>From</span>
          <input type="date" aria-label="From" value={dateFrom} onChange={e => setDateFrom(e.target.value)} className="input-field py-1.5 px-3 text-sm rounded-lg" />
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>To</span>
          <input type="date" aria-label="To" value={dateTo} onChange={e => setDateTo(e.target.value)} className="input-field py-1.5 px-3 text-sm rounded-lg" />
        </div>
        {(siteFilter !== 'all' || gradeFilter !== 'all' || dateFrom || dateTo) && (
          <button onClick={() => { setSiteFilter('all'); setGradeFilter('all'); setDateFrom(''); setDateTo(''); }} className="flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs" style={{ color: 'var(--danger)', backgroundColor: 'color-mix(in srgb, var(--danger) 10%, transparent)' }}>
            <Icon name="XMarkIcon" size={12} />Clear
          </button>
        )}
      </div>

      {/* Deliveries table */}
      <div className="rounded-xl border overflow-hidden" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border)', backgroundColor: 'var(--muted)' }}>
                {['Date', 'Site', 'Supplier', 'Grade', 'Driver / Vehicle', 'Cost/L', 'Dips before', 'Dips after', 'Into tank', 'Qty @ 20°C', 'Gain/Loss', 'Actions'].map(h => sort.th(h, "px-4 py-3 text-left text-xs font-semibold whitespace-nowrap", { color: 'var(--muted-foreground)' }))}
              </tr>
            </thead>
            <tbody>
              {sort.sorted.map((d, idx) => (
                <tr key={d.id} {...rowOpen(() => setOpenId(d.id), `Open delivery ${d.deliveryNoteNo || d.deliveryDate}`)}
                    style={{ cursor: 'pointer', borderBottom: idx < filtered.length - 1 ? '1px solid var(--border)' : 'none' }} className="hover:bg-muted/40 transition-colors">
                  <td className="px-4 py-3 text-xs font-medium text-foreground whitespace-nowrap">{d.deliveryDate}</td>
                  <td className="px-4 py-3 text-xs text-foreground whitespace-nowrap">{d.site}</td>
                  <td className="px-4 py-3 text-xs text-foreground whitespace-nowrap">{d.supplier}</td>
                  <td className="px-4 py-3">
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium">
                      <span className="w-2 h-2 rounded-full" style={{ backgroundColor: d.gradeColor }} />
                      {d.grade}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <p className="text-xs text-foreground">{d.driverName}</p>
                    <p className="text-xs font-mono-nums" style={{ color: 'var(--muted-foreground)' }}>{d.vehicleReg}</p>
                  </td>
                  <td className="px-4 py-3 text-xs font-mono-nums text-foreground">{fmt(d.costPricePerLitre)}</td>
                  <td className="px-4 py-3 text-xs font-mono-nums text-foreground">{fmt(d.dipsBefore)} L</td>
                  <td className="px-4 py-3 text-xs font-mono-nums text-foreground">{fmt(d.dipsAfter)} L</td>
                  <td className="px-4 py-3 text-xs font-mono-nums font-semibold" style={{ color: 'var(--primary)' }}>{fmt(d.intoTank)} L</td>
                  <td className="px-4 py-3 text-xs font-mono-nums text-foreground">{fmt(d.invoiceQty)} L</td>
                  <td className="px-4 py-3">
                    <span className="text-xs font-bold font-mono-nums px-2 py-0.5 rounded-full" style={{ backgroundColor: d.gainLoss >= 0 ? 'color-mix(in srgb, var(--success) 10%, transparent)' : 'color-mix(in srgb, var(--danger) 10%, transparent)', color: d.gainLoss >= 0 ? 'var(--success)' : 'var(--danger)' }}>
                      {d.gainLoss >= 0 ? '+' : ''}{fmt(d.gainLoss)} L
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-1">
                      {can('delivery.receive') && (<button onClick={() => openEdit(d)} className="p-1.5 rounded-lg hover:bg-muted transition-colors" aria-label="Edit" title="Edit">
                        <Icon name="PencilSquareIcon" size={13} style={{ color: 'var(--primary)' } as React.CSSProperties} />
                      </button>)}
                      {can('delivery.receive') && (<button onClick={() => handleDelete(d.id)} className="p-1.5 rounded-lg hover:bg-muted transition-colors" aria-label="Delete" title="Delete">
                        <Icon name="TrashIcon" size={13} style={{ color: 'var(--danger)' } as React.CSSProperties} />
                      </button>)}
                    </div>
                  </td>
                </tr>
              ))}
              {loadError && (
                <tr><td colSpan={12} className="px-4 py-8 text-center text-xs" data-load-error>
                  <span className="font-semibold" style={{ color: 'var(--destructive)' }}>Could not load the deliveries. </span>
                  <span style={{ color: 'var(--muted-foreground)' }}>{loadError} </span>
                  <button type="button" className="underline" onClick={() => reloadDeliveries()}>Try again</button>
                </td></tr>
              )}
              {!loadError && filtered.length === 0 && (
                <tr><td colSpan={12} className="px-4 py-8 text-center text-xs" style={{ color: 'var(--muted-foreground)' }}>
                  {loading ? 'Loading the deliveries…' : 'No deliveries found matching filters'}
                </td></tr>
              )}
            </tbody>
            {filtered.length > 0 && (
              <tfoot>
                <tr style={{ borderTop: '2px solid var(--border)', backgroundColor: 'var(--muted)' }}>
                  <td colSpan={8} className="px-4 py-3 text-xs font-bold text-foreground">Totals</td>
                  <td className="px-4 py-3 font-mono-nums text-sm font-bold" style={{ color: 'var(--primary)' }}>{fmt(totalVolume)} L</td>
                  <td />
                  <td className="px-4 py-3">
                    <span className="text-xs font-bold font-mono-nums px-2 py-0.5 rounded-full" style={{ backgroundColor: totalGainLoss >= 0 ? 'color-mix(in srgb, var(--success) 10%, transparent)' : 'color-mix(in srgb, var(--danger) 10%, transparent)', color: totalGainLoss >= 0 ? 'var(--success)' : 'var(--danger)' }}>
                      {totalGainLoss >= 0 ? '+' : ''}{fmt(totalGainLoss)} L
                    </span>
                  </td>
                  <td />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
      </div>
      {opened && (
        <DetailDrawer
          title={`Delivery ${opened.deliveryNoteNo || ''}`.trim()}
          subtitle={`${opened.deliveryDate} at ${opened.site}`}
          onClose={() => setOpenId(null)}
          fields={[
            ['Supplier', opened.supplier],
            ['Fuel', opened.grade],
            ['Driver', opened.driverName],
            ['Truck', opened.vehicleReg],
            ['Quantity at 20°C (note)', `${fmt(opened.invoiceQty)} L`],
            ['Dip before', `${fmt(opened.dipsBefore)} L`],
            ['Dip after', `${fmt(opened.dipsAfter)} L`],
            ['Into the tank', `${fmt(opened.intoTank)} L`],
            ['Against the note', `${opened.gainLoss >= 0 ? '+' : ''}${fmt(opened.gainLoss)} L`],
            ['Cost per litre', `${cur()} ${fmt(opened.costPricePerLitre, moneyPlaces())}`],
            ['Cost (paid at 20°C)', `${cur()} ${fmt(opened.invoiceQty * opened.costPricePerLitre, moneyPlaces())}`],
            ['Approval', opened.approval === 'APPROVED' ? `Approved by ${opened.approvedBy || 'a manager'}` : opened.approval === 'AWAITING' ? 'Waiting for a manager' : 'Not received yet'],
          ]}
        >
          {opened.gainLoss < 0 && (
            <p className="text-xs" style={{ color: 'var(--danger)' }}>
              The tank received {fmt(Math.abs(opened.gainLoss))} L less than the note at 20°C. The transporter owes it at cost; it is on the truck statement. Re-dip if the dips are in doubt.
            </p>
          )}
          {opened.approval === 'AWAITING' && can('delivery.approve') && opened.receivedBy !== user?.staffId && (
            <div className="space-y-2 pt-2">
              <label className="text-xs font-medium block" style={{ color: 'var(--muted-foreground)' }} htmlFor="approval-note">
                What you checked (needed when the truck is short or over beyond the allowed transit loss)
              </label>
              <input id="approval-note" type="text" value={approvalNote} onChange={(e) => setApprovalNote(e.target.value)}
                     className="input-field py-2 px-3 text-sm w-full rounded-lg" placeholder="e.g. seals intact, re-dipped, claim raised with transporter" />
              <button type="button" disabled={approving} onClick={() => void approve(opened.deliveryId)}
                      className="btn-primary px-3 py-2 rounded-lg text-sm font-medium">
                {approving ? 'Approving…' : 'Approve this delivery'}
              </button>
            </div>
          )}
          {opened.approval === 'AWAITING' && can('delivery.approve') && opened.receivedBy === user?.staffId && (
            <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
              You received this delivery, so another manager approves it.
            </p>
          )}
        </DetailDrawer>
      )}
    </div>
  );
}
