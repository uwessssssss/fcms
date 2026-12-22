'use client';

/**
 * (1240) What each transporter owes for short trucks, once head office has
 * approved the truck, and how it was cleared: taken off a payment to the
 * transporter, paid, or waived. Head office records the clearing.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { cur, moneyPlaces } from '@/lib/currency';
import { useToast } from '@/components/ui/Toast';
import type { TransporterBalanceRow } from '@/types/api';

const card = { backgroundColor: 'var(--card)', borderColor: 'var(--border)' } as const;
const muted = { color: 'var(--muted-foreground)' } as const;
const money = (n: number) => `${cur()} ${n.toLocaleString(undefined, { minimumFractionDigits: moneyPlaces(), maximumFractionDigits: moneyPlaces() })}`;

export default function TransporterDeductions() {
  const { showToast } = useToast();
  const [rows, setRows] = useState<TransporterBalanceRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<{ id: string; method: string; amount: string; reference: string; note: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    api.get<TransporterBalanceRow[]>('/api/deliveries/transporters/balances')
      .then((r) => { setRows(r); setError(null); })
      .catch((e) => setError((e as ApiError).message));
  }, []);
  useEffect(() => { load(); }, [load]);

  const save = async () => {
    if (!form) return;
    if (!(Number(form.amount) > 0)) { showToast('Enter the amount', 'error'); return; }
    setSaving(true);
    try {
      await api.post(`/api/deliveries/transporters/${form.id}/settle`, {
        method: form.method, amount: Number(form.amount), reference: form.reference, note: form.note || null,
      });
      showToast('Recorded against the transporter', 'success');
      setForm(null);
      load();
    } catch (e) {
      showToast((e as ApiError).message, 'error');
    } finally {
      setSaving(false);
    }
  };

  if (error) return null;   // not a reader of reports: the statement below still shows
  if (!rows || rows.length === 0) return null;
  return (
    <div className="rounded-xl border overflow-hidden" style={card} data-transporter-deductions="">
      <div className="px-4 py-3 border-b" style={{ borderColor: 'var(--border)' }}>
        <h3 className="text-sm font-semibold text-foreground">Transporter deductions</h3>
        <p className="text-xs" style={muted}>Short trucks head office has approved, to take off each transporter&apos;s next payment.</p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead><tr style={muted}>
            {['Transporter', 'Short trucks', 'Approved, owed', 'Waiting approval', 'Deducted', 'Paid', 'Waived', 'Left to deduct', ''].map((h) =>
              <th key={h} className={`p-2 ${h === 'Transporter' ? 'text-left' : 'text-right'}`}>{h}</th>)}
          </tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.transporterId} className="border-t" style={{ borderColor: 'var(--border)' }}>
                <td className="p-2">{r.name}</td>
                <td className="p-2 text-right font-mono-nums">{r.shortTrucks}</td>
                <td className="p-2 text-right font-mono-nums">{money(r.owedApproved)}</td>
                <td className="p-2 text-right font-mono-nums">{money(r.awaitingApproval)}</td>
                <td className="p-2 text-right font-mono-nums">{money(r.deducted)}</td>
                <td className="p-2 text-right font-mono-nums">{money(r.paid)}</td>
                <td className="p-2 text-right font-mono-nums">{money(r.waived)}</td>
                <td className="p-2 text-right font-mono-nums font-semibold" style={{ color: r.toDeduct > 0 ? 'var(--danger)' : undefined }}>{money(r.toDeduct)}</td>
                <td className="p-2 text-right">
                  {r.toDeduct > 0 && (
                    <button type="button" className="btn-secondary px-2 py-1 rounded text-xs"
                            onClick={() => setForm({ id: r.transporterId, method: 'DEDUCTED', amount: String(r.toDeduct), reference: '', note: '' })}>
                      Clear
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {form && (
        <div className="border-t p-4 grid gap-2 sm:grid-cols-4" style={{ borderColor: 'var(--border)' }}>
          <label className="text-xs">How
            <select className="input-field text-xs w-full" value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })}>
              <option value="DEDUCTED">Taken off a payment</option>
              <option value="PAID">Paid by the transporter</option>
              <option value="WAIVED">Waived</option>
            </select>
          </label>
          <label className="text-xs">Amount
            <input className="input-field text-xs w-full" type="number" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
          </label>
          <label className="text-xs">Payment or receipt reference
            <input className="input-field text-xs w-full" value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} />
          </label>
          <label className="text-xs">Note
            <input className="input-field text-xs w-full" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
          </label>
          <div className="sm:col-span-4 flex gap-2 justify-end">
            <button type="button" className="btn-secondary px-3 py-1.5 rounded-lg text-xs" onClick={() => setForm(null)}>Cancel</button>
            <button type="button" className="btn-primary px-3 py-1.5 rounded-lg text-xs" disabled={saving || form.reference.trim().length < 3}
                    onClick={save}>{saving ? 'Saving…' : 'Record'}</button>
          </div>
        </div>
      )}
    </div>
  );
}
