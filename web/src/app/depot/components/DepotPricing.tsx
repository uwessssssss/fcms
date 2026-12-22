'use client';

/**
 * (1260) Head office's floor price per product, and the loads below it that
 * wait for head office. A depot asks with a reason; head office approves or
 * refuses; an approved price lets that customer's load go out once.
 */
import { useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useToast } from '@/components/ui/Toast';
import type { FloorPriceRow, PriceRequestRow } from '@/types/api';

const HEAD_OFFICE = ['head-office', 'system-admin', 'accountant', 'director'];

export function waitedFor(iso: string): string {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  return h < 48 ? `${h} h ${mins % 60} min` : `${Math.floor(h / 24)} days`;
}

export default function DepotPricing({ role, products, floors, requests, onChange }: {
  role: string;
  products: { id: string; code: string }[];
  floors: FloorPriceRow[];
  requests: PriceRequestRow[];
  onChange: () => void;
}) {
  const { showToast } = useToast();
  const ho = HEAD_OFFICE.includes(role);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ productId: '', price: '' });
  const [notes, setNotes] = useState<Record<string, string>>({});
  const pending = requests.filter((r) => r.status === 'PENDING');
  const recent = requests.filter((r) => r.status !== 'PENDING').slice(0, 8);

  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); showToast(label, 'success'); onChange(); }
    catch (e) { showToast((e as ApiError).message, 'error'); }
    finally { setBusy(false); }
  };

  return (
    <div className="rounded-xl border p-4 space-y-3" style={{ background: 'var(--card)', borderColor: 'var(--border)' }} data-depot-pricing>
      <h2 className="text-sm font-semibold text-foreground">Floor prices and prices waiting for head office</h2>
      <table className="w-full text-xs">
        <thead><tr className="text-left" style={{ color: 'var(--muted-foreground)' }}>
          <th className="py-1">Product</th><th>Applies to</th><th className="text-right">Floor per litre</th><th>Set by</th></tr></thead>
        <tbody>
          {floors.length === 0 && <tr><td colSpan={4} className="py-2" style={{ color: 'var(--muted-foreground)' }}>No floor price set yet.</td></tr>}
          {floors.map((f) => (
            <tr key={`${f.productId}-${f.siteId ?? 'all'}`} className="border-t" style={{ borderColor: 'var(--border)' }}>
              <td className="py-1">{f.productCode}</td><td>{f.siteName ?? 'Every depot'}</td>
              <td className="text-right">{f.unitPrice.toLocaleString()}</td><td>{f.setByName}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {ho && (
        <div className="flex gap-2 items-center">
          <select className="input-field text-xs" value={form.productId} onChange={(e) => setForm({ ...form, productId: e.target.value })}>
            <option value="">Product...</option>
            {products.map((p) => <option key={p.id} value={p.id}>{p.code}</option>)}
          </select>
          <input type="number" min={0} placeholder="Floor per litre" className="input-field text-xs w-32" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
          <button disabled={busy || !form.productId || !(Number(form.price) > 0)} className="px-3 py-1.5 rounded-lg text-xs font-semibold"
                  style={{ background: 'var(--primary)', color: 'var(--primary-foreground)' }}
                  onClick={() => {
                    if (!(Number(form.price) > 0)) return;
                    void run('Floor price set', () => api.post('/api/depot/floor-prices', { productId: form.productId, siteId: null, unitPrice: Number(form.price) }));
                  }}>
            Set floor
          </button>
        </div>
      )}

      <h3 className="text-xs font-semibold text-foreground pt-2">Waiting for head office ({pending.length})</h3>
      {pending.length === 0 && <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>Nothing is waiting.</p>}
      {pending.map((r) => (
        <div key={r.id} className="rounded-lg border p-2 text-xs space-y-1" style={{ borderColor: 'var(--border)' }} data-price-request={r.id}>
          <div><b>{r.customerName}</b> · {r.productCode} · {r.litres.toLocaleString()} L at {r.unitPrice.toLocaleString()} (floor {r.floorPrice.toLocaleString()}) · {r.siteName}</div>
          <div style={{ color: 'var(--muted-foreground)' }}>{r.reason} · asked by {r.requestedByName}, waiting {waitedFor(r.requestedAt)}</div>
          {ho && (
            <div className="flex gap-2">
              <input placeholder="Note (optional)" className="input-field text-xs flex-1" value={notes[r.id] ?? ''} onChange={(e) => setNotes({ ...notes, [r.id]: e.target.value })} />
              <button disabled={busy} className="px-2 py-1 rounded text-xs font-semibold" style={{ background: 'var(--primary)', color: 'var(--primary-foreground)' }}
                      onClick={() => void run('Price approved', () => api.post(`/api/depot/price-requests/${r.id}/decide`, { approve: true, note: notes[r.id] ?? null }))}>Approve</button>
              <button disabled={busy} className="px-2 py-1 rounded text-xs border" style={{ borderColor: 'var(--border)' }}
                      onClick={() => void run('Price refused', () => api.post(`/api/depot/price-requests/${r.id}/decide`, { approve: false, note: notes[r.id] ?? null }))}>Refuse</button>
            </div>
          )}
        </div>
      ))}
      {recent.length > 0 && (
        <details className="text-xs"><summary className="cursor-pointer">Recent decisions</summary>
          {recent.map((r) => (
            <div key={r.id} className="py-1">{r.customerName} · {r.productCode} at {r.unitPrice.toLocaleString()}: {r.status.toLowerCase()} by {r.decidedByName ?? '-'}{r.decisionNote ? ` (${r.decisionNote})` : ''}</div>
          ))}
        </details>
      )}
    </div>
  );
}
