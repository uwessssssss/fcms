'use client';

/**
 * (1270) Who holds the shop stock this shift. A nozzle's display is given to
 * the attendant on that nozzle, the shop to its own person. At the close each
 * lot is counted by someone else; what is missing after that person's own
 * sales is charged to them at the selling price. The shift does not close
 * with a lot uncounted.
 */
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useToast } from '@/components/ui/Toast';
import type { AssignmentView, DryCustodyRow, DryItemView } from '@/types/api';

export default function DryCustody({ shiftId, assignments, mode }: {
  shiftId: string;
  assignments: AssignmentView[];
  /** issue: give stock out (shift running). count: count it back (closing). */
  mode: 'issue' | 'count';
}) {
  const { showToast } = useToast();
  const [rows, setRows] = useState<DryCustodyRow[]>([]);
  const [items, setItems] = useState<DryItemView[]>([]);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ place: 'NOZZLE_DISPLAY', assignmentId: '', holderId: '', itemId: '', qty: '' });
  const [counts, setCounts] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const [r, it] = await Promise.all([
        api.get<DryCustodyRow[]>(`/api/dry-stock/shifts/${shiftId}/custody`),
        mode === 'issue' ? api.get<DryItemView[]>('/api/dry-stock/items').catch(() => [] as DryItemView[]) : Promise.resolve([] as DryItemView[]),
      ]);
      setRows(r); setItems(it);
    } catch { /* the panel stays empty; the close itself still checks */ }
  }, [shiftId, mode]);
  useEffect(() => { void load(); }, [load]);

  const active = assignments.filter((a) => a.state === 'ACTIVE');
  const people = Array.from(new Map(active.map((a) => [a.attendantId, a.attendantName])).entries());
  const uncounted = rows.filter((r) => r.countedAt === null);

  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); showToast(label, 'success'); await load(); }
    catch (e) { showToast((e as ApiError).message, 'error'); }
    finally { setBusy(false); }
  };

  if (mode === 'count' && rows.length === 0) return null;

  return (
    <div className="rounded-lg border p-3 space-y-2 text-xs" style={{ borderColor: 'var(--border)' }} data-dry-custody={mode}>
      <div className="font-semibold text-foreground">
        Shop stock held this shift{mode === 'count' && uncounted.length > 0 ? ` · ${uncounted.length} to count before closing` : ''}
      </div>
      {rows.length > 0 && (
        <table className="w-full">
          <thead><tr className="text-left" style={{ color: 'var(--muted-foreground)' }}>
            <th className="py-1">Held by</th><th>Where</th><th>Item</th><th className="text-right">Given</th>
            <th className="text-right">Sold</th><th className="text-right">Counted</th><th className="text-right">Charged</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t" style={{ borderColor: 'var(--border)' }}>
                <td className="py-1">{r.holderName}</td>
                <td>{r.place === 'SHOP' ? 'Shop' : `Display ${r.nozzleCode ?? ''}`}</td>
                <td>{r.itemName}</td>
                <td className="text-right">{r.issuedQty}</td>
                <td className="text-right">{r.soldQty}</td>
                <td className="text-right">
                  {r.countedAt ? r.countedQty : mode === 'count' ? (
                    <span className="inline-flex gap-1">
                      <input type="number" min={0} className="input-field w-16 text-right text-xs" placeholder={String(r.issuedQty - r.soldQty)}
                             value={counts[r.id] ?? ''} onChange={(e) => setCounts({ ...counts, [r.id]: e.target.value })} />
                      <button disabled={busy || counts[r.id] === undefined || counts[r.id] === ''} className="px-2 rounded border" style={{ borderColor: 'var(--border)' }}
                              onClick={() => {
                                if (counts[r.id] === undefined || counts[r.id] === '') return;
                                void run('Counted', () => api.post(`/api/dry-stock/custody/${r.id}/count`, { countedQty: Number(counts[r.id]) }));
                              }}>Save</button>
                    </span>
                  ) : '\u2014'}
                </td>
                <td className="text-right">{r.countedAt ? (r.charged ? r.charged.toLocaleString() : '0') : '\u2014'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {mode === 'issue' && (
        <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))' }}>
          <select className="input-field text-xs" value={form.place} onChange={(e) => setForm({ ...form, place: e.target.value, assignmentId: '', holderId: '' })}>
            <option value="NOZZLE_DISPLAY">Nozzle display</option>
            <option value="SHOP">Shop</option>
          </select>
          {form.place === 'NOZZLE_DISPLAY' ? (
            <select className="input-field text-xs" value={form.assignmentId} onChange={(e) => setForm({ ...form, assignmentId: e.target.value })}>
              <option value="">Nozzle and attendant...</option>
              {active.map((a) => <option key={a.id} value={a.id}>{a.pumpCode} · {a.nozzleCode} · {a.attendantName}</option>)}
            </select>
          ) : (
            <select className="input-field text-xs" value={form.holderId} onChange={(e) => setForm({ ...form, holderId: e.target.value })}>
              <option value="">Shop person...</option>
              {people.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          )}
          <select className="input-field text-xs" value={form.itemId} onChange={(e) => setForm({ ...form, itemId: e.target.value })}>
            <option value="">Item...</option>
            {items.map((i) => <option key={i.itemId} value={i.itemId}>{i.name} ({i.onHand} on hand)</option>)}
          </select>
          <input type="number" min={0} placeholder="Quantity" className="input-field text-xs" value={form.qty} onChange={(e) => setForm({ ...form, qty: e.target.value })} />
          <button disabled={busy || !form.itemId || !(Number(form.qty) > 0) || (form.place === 'SHOP' ? !form.holderId : !form.assignmentId)}
                  className="py-1.5 rounded-lg text-xs font-semibold" style={{ background: 'var(--primary)', color: 'var(--primary-foreground)' }}
                  onClick={() => {
                    if (!(Number(form.qty) > 0)) return;
                    const a = active.find((x) => x.id === form.assignmentId);
                    void run('Stock given out', () => api.post('/api/dry-stock/custody', {
                      shiftId, place: form.place, itemId: form.itemId, qty: Number(form.qty),
                      holderId: form.place === 'SHOP' ? form.holderId : a?.attendantId, nozzleId: form.place === 'SHOP' ? null : a?.nozzleId,
                    }));
                    setForm({ ...form, qty: '' });
                  }}>
            Give out
          </button>
        </div>
      )}
    </div>
  );
}
