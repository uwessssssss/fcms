'use client';

/**
 * The last transaction on each card terminal, mobile-money till and voucher
 * channel this shift (1320).
 *
 * Where the shift's takings END on the bank or mobile-money statement: the
 * statement lines after the previous shift's last transaction, up to this
 * one, are this shift's. Optional -- the close does not wait for it -- and
 * fixed once the shift is closed. Each row saves on its own.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { cur, money } from '@/lib/currency';
import { useCan } from '@/lib/useCan';
import { useToast } from '@/components/ui/Toast';
import Icon from '@/components/ui/AppIcon';
import type { ChannelCutoffRow } from '@/types/api';

const KIND: Record<string, string> = { CARD: 'Card terminal', MOBILE_MONEY: 'Mobile money till', VOUCHER: 'Vouchers' };
const WHERE: Record<string, string> = {
  CARD: 'the last receipt the terminal printed',
  MOBILE_MONEY: 'the last payment on the till statement',
  VOUCHER: 'the last voucher taken',
};

export default function ChannelCutoffs({ shiftId, editable }: { shiftId: string; editable: boolean }) {
  const can = useCan();
  const { showToast } = useToast();
  const [rows, setRows] = useState<ChannelCutoffRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Record<string, { ref: string; amount: string }>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const mayEdit = editable && can('cashup.declare');

  const load = useCallback(async () => {
    try {
      const list = await api.get<ChannelCutoffRow[]>(`/api/shifts/${shiftId}/channel-cutoffs`);
      setRows(list);
      setDraft(Object.fromEntries(list.map((r) => [r.channelId, {
        ref: r.lastTxnRef ?? '', amount: r.lastTxnAmount === null ? '' : String(r.lastTxnAmount),
      }])));
      setError(null);
    } catch (e) {
      setError(`Could not load the terminals and tills: ${(e as ApiError).message}`);
    }
  }, [shiftId]);
  useEffect(() => { void load(); }, [load]);

  const save = async (r: ChannelCutoffRow) => {
    const d = draft[r.channelId] ?? { ref: '', amount: '' };
    setSaving(r.channelId);
    try {
      await api.put(`/api/shifts/${shiftId}/channel-cutoffs/${r.channelId}`, {
        lastTxnRef: d.ref.trim() || null,
        lastTxnAmount: d.amount === '' ? null : Number(d.amount),
      });
      showToast(d.ref.trim() ? `${r.name}: last transaction saved` : `${r.name}: last transaction cleared`, 'success');
      await load();
    } catch (e) {
      showToast((e as ApiError).message, 'error');
    } finally {
      setSaving(null);
    }
  };

  return (
    <div className="rounded-xl border overflow-hidden lg:col-span-2" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
         data-channel-cutoffs="">
      <div className="px-5 py-4 border-b flex items-center gap-2" style={{ borderColor: 'var(--border)' }}>
        <Icon name="CreditCardIcon" size={16} style={{ color: 'var(--primary)' } as React.CSSProperties} />
        <h2 className="text-sm font-semibold text-foreground">Last transaction on each terminal and till</h2>
      </div>
      <div className="p-5 space-y-3 text-sm">
        <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
          Where this shift ends on the bank or mobile-money statement. The next shift&apos;s takings start after it,
          so reconciling is a matter of reading between two lines. Optional: the shift closes without it.
        </p>
        {error && <p className="text-xs" style={{ color: 'var(--danger)' }}>{error} <button type="button" className="underline" onClick={() => void load()}>Try again</button></p>}
        {rows === null && !error && <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>Loading...</p>}
        {rows?.length === 0 && (
          <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
            This station has no card terminal, mobile-money till or voucher channel. Add them under Administration, payment channels.
          </p>
        )}
        {rows && rows.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr style={{ color: 'var(--muted-foreground)' }}>
                  <th className="text-left p-2">Terminal or till</th>
                  <th className="text-left p-2">Last transaction ID</th>
                  <th className="text-right p-2">Its amount ({cur()})</th>
                  <th className="text-left p-2">Previous shift ended at</th>
                  {mayEdit && <th className="p-2" />}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const d = draft[r.channelId] ?? { ref: '', amount: '' };
                  const changed = d.ref.trim() !== (r.lastTxnRef ?? '') || (d.amount === '' ? null : Number(d.amount)) !== r.lastTxnAmount;
                  return (
                    <tr key={r.channelId} className="border-t" style={{ borderColor: 'var(--border)' }} data-cutoff={r.code}>
                      <td className="p-2">
                        <div className="font-medium">{r.name}{r.tillNumber ? ` · till ${r.tillNumber}` : ''}</div>
                        <div style={{ color: 'var(--muted-foreground)' }}>{KIND[r.kind] ?? r.kind}: {WHERE[r.kind] ?? 'the last transaction'}</div>
                      </td>
                      <td className="p-2">
                        {mayEdit ? (
                          <input aria-label={`${r.name}: last transaction ID`} className="input-field w-44" value={d.ref} maxLength={64}
                                 placeholder="e.g. MP231231.0955.C07"
                                 onChange={(e) => setDraft((x) => ({ ...x, [r.channelId]: { ...d, ref: e.target.value } }))} />
                        ) : (r.lastTxnRef ?? <span style={{ color: 'var(--muted-foreground)' }}>Not recorded</span>)}
                      </td>
                      <td className="p-2 text-right">
                        {mayEdit ? (
                          <input aria-label={`${r.name}: amount of the last transaction`} type="number" min={0} className="input-field w-32 text-right"
                                 value={d.amount} placeholder="0"
                                 onChange={(e) => setDraft((x) => ({ ...x, [r.channelId]: { ...d, amount: e.target.value } }))} />
                        ) : (r.lastTxnAmount === null ? '' : money(r.lastTxnAmount))}
                      </td>
                      <td className="p-2" style={{ color: 'var(--muted-foreground)' }}>
                        {r.previousRef ? <>{r.previousRef}{r.previousAmount !== null ? ` · ${money(r.previousAmount)}` : ''}</> : 'Not recorded'}
                      </td>
                      {mayEdit && (
                        <td className="p-2 text-right">
                          <button type="button" className="px-3 py-1.5 rounded-md font-semibold disabled:opacity-50"
                                  style={{ background: 'var(--muted)' }} disabled={!changed || saving === r.channelId}
                                  onClick={() => void save(r)}>
                            {saving === r.channelId ? 'Saving...' : d.ref.trim() || !r.lastTxnRef ? 'Save' : 'Clear'}
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
