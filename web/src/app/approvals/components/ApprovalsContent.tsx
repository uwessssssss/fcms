'use client';

/**
 * (1290) Everything that waits for head office, oldest first, with how long
 * it has waited. Prices below the floor and write-offs are decided here;
 * trucks and stock counts open the screen where they are approved.
 */
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { api, ApiError } from '@/lib/api';
import { useToast } from '@/components/ui/Toast';
import { money } from '@/lib/currency';
import { waitedFor } from '@/app/depot/components/DepotPricing';
import type { ApprovalRow } from '@/types/api';

const KIND: Record<ApprovalRow['kind'], string> = {
  TRUCK: 'Truck short or over',
  STOCK_COUNT: 'Fuel stock count',
  PRICE: 'Depot price below the floor',
  WRITEOFF: 'Shop stock write-off',
};

export default function ApprovalsContent() {
  const { showToast } = useToast();
  const [rows, setRows] = useState<ApprovalRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try { setRows(await api.get<ApprovalRow[]>('/api/approvals')); setError(null); }
    catch (e) { setError((e as ApiError).message); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const decide = async (r: ApprovalRow, approve: boolean) => {
    setBusy(true);
    try {
      const body = { approve, note: notes[r.id] ?? null };
      if (r.kind === 'PRICE') await api.post(`/api/depot/price-requests/${r.id}/decide`, body);
      else await api.post(`/api/dry-stock/writeoffs/${r.id}/decide`, body);
      showToast(approve ? 'Approved' : 'Refused', 'success');
      await load();
    } catch (e) { showToast((e as ApiError).message, 'error'); }
    finally { setBusy(false); }
  };

  const oldest = rows && rows.length > 0 ? waitedFor(rows[0].waitingSince) : null;

  return (
    <div className="space-y-4" data-approvals>
      <div>
        <h1 className="text-lg font-semibold text-foreground">Waiting for head office</h1>
        <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
          {rows === null ? 'Loading...' : rows.length === 0 ? 'Nothing is waiting.' : `${rows.length} waiting; the oldest for ${oldest}.`}
        </p>
      </div>
      {error && <p className="text-xs" style={{ color: 'var(--destructive)' }}>{error}</p>}
      {rows?.map((r) => (
        <div key={`${r.kind}-${r.id}`} className="rounded-xl border p-3 text-xs space-y-1" style={{ background: 'var(--card)', borderColor: 'var(--border)' }} data-approval={r.kind}>
          <div className="flex justify-between gap-2">
            <b className="text-foreground">{KIND[r.kind]} · {r.siteName}</b>
            <span style={{ color: 'var(--muted-foreground)' }}>waiting {waitedFor(r.waitingSince)}</span>
          </div>
          <div>{r.summary}</div>
          <div style={{ color: 'var(--muted-foreground)' }}>
            {r.requestedByName ? `From ${r.requestedByName}. ` : ''}
            {r.kind === 'TRUCK' && (r.litres ?? 0) > 0 ? `${r.litres} L short, ${money(r.amount ?? 0)} at cost, owed by the transporter once approved. ` : ''}
            {r.kind === 'TRUCK' && (r.gainLitres ?? 0) > 0 ? `${r.gainLitres} L over. ` : ''}
            {r.kind === 'PRICE' && r.amount ? `${money(r.amount)} below the floor on ${r.litres} L. ` : ''}
            {r.kind === 'WRITEOFF' && r.amount ? `${money(r.amount)} at cost. ` : ''}
          </div>
          {r.kind === 'PRICE' || r.kind === 'WRITEOFF' ? (
            <div className="flex gap-2">
              <input placeholder="Note (optional)" className="input-field text-xs flex-1" value={notes[r.id] ?? ''} onChange={(e) => setNotes({ ...notes, [r.id]: e.target.value })} />
              <button disabled={busy} className="px-2 py-1 rounded text-xs font-semibold" style={{ background: 'var(--primary)', color: 'var(--primary-foreground)' }} onClick={() => void decide(r, true)}>Approve</button>
              <button disabled={busy} className="px-2 py-1 rounded text-xs border" style={{ borderColor: 'var(--border)' }} onClick={() => void decide(r, false)}>Refuse</button>
            </div>
          ) : (
            <Link href={r.actAt} className="underline" style={{ color: 'var(--primary)' }}>Open to approve</Link>
          )}
        </div>
      ))}
    </div>
  );
}
