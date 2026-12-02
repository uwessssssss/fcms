'use client';
import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import DetailDrawer from '@/components/ui/DetailDrawer';
import { rowOpen } from '@/lib/rowOpen';
import { cur } from '@/lib/currency';
import { api, ApiError } from '@/lib/api';
import type { PaymentDetail } from '@/types/api';

const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 2 });
const METHOD: Record<string, string> = {
  CASH: 'Cash', BANK: 'Bank transfer', MOBILE_MONEY: 'Mobile money', CHEQUE: 'Cheque', CONTRA: 'Set off against what we owe them',
};

/**
 * One customer payment: what it paid off, oldest first, as the account settles
 * it; its journal; and the bank line it was matched to. Opened from a
 * statement's payment line, a payment in the transactions list, the payment's
 * journal in the books, or a link (?payment=<id>).
 */
export default function PaymentDrawer({ paymentId, onClose }: { paymentId: string; onClose: () => void }) {
  const router = useRouter();
  const [p, setP] = useState<PaymentDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setP(null);
    setError(null);
    api.get<PaymentDetail>(`/api/credit/payments/${paymentId}`)
      .then((r) => { if (!cancelled) setP(r); })
      .catch((e) => { if (!cancelled) setError((e as ApiError).message); });
    return () => { cancelled = true; };
  }, [paymentId]);

  if (error) {
    return (
      <DetailDrawer title="Payment" onClose={onClose} fields={[]}>
        <p className="text-sm" style={{ color: 'var(--destructive)' }}>{error}</p>
      </DetailDrawer>
    );
  }
  if (!p) {
    return (
      <DetailDrawer title="Payment" onClose={onClose} fields={[]}>
        <p className="text-sm" style={{ color: 'var(--muted-foreground)' }}>Loading the payment…</p>
      </DetailDrawer>
    );
  }

  const applied = p.applied.reduce((s, a) => s + a.appliedAmount, 0);
  const held = Math.round((p.amount - applied) * 100) / 100;

  return (
    <DetailDrawer
      title={`Payment from ${p.customerName}`}
      subtitle={`${p.businessDate}${p.clock ? ` ${p.clock}` : ''} · ${METHOD[p.method] ?? p.method}`}
      onClose={onClose}
      fields={[
        ['Amount', `${cur()} ${fmt(p.amount)}`],
        ['How', METHOD[p.method] ?? p.method],
        ['Reference', p.reference],
        ['Received by', p.receivedByName],
        ['Day', p.businessDate],
        ['Time', p.clock],
        ['Owed before', `${cur()} ${fmt(p.balanceBefore)}`],
        ['Owed after', p.balanceAfter < 0 ? `${cur()} ${fmt(-p.balanceAfter)} paid ahead` : `${cur()} ${fmt(p.balanceAfter)}`],
      ]}>
      <div data-payment={p.id} className="space-y-4">
        <section className="space-y-1">
          <h3 className="text-sm font-semibold text-foreground">What it paid off</h3>
          <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
            Payments settle the oldest unpaid sales first. Tap a sale for its shift or load.
          </p>
          {p.applied.length === 0 && (
            <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>Nothing yet: everything billed before it was already paid.</p>
          )}
          {p.applied.length > 0 && (
            <table className="w-full text-xs" data-payment-applied="">
              <thead>
                <tr style={{ color: 'var(--muted-foreground)' }}>
                  <th className="text-left py-1">Day</th><th className="text-left py-1">Sale</th>
                  <th className="text-right py-1">Billed</th><th className="text-right py-1">Paid by this</th>
                </tr>
              </thead>
              <tbody>
                {p.applied.map((a) => (
                  <tr key={a.chargeId} className="border-t" style={{ borderColor: 'var(--border)' }}
                      {...(a.link ? rowOpen(() => router.push(a.link as string), a.source === 'DEPOT' ? 'Open this depot load' : 'Open the shift this was sold in') : {})}>
                    <td className="py-1">{a.businessDate}</td>
                    <td className="py-1">{a.source === 'DEPOT' ? 'Depot load' : 'Fuel'} {a.reference ?? ''}</td>
                    <td className="py-1 text-right font-mono-nums">{fmt(a.chargeAmount)}</td>
                    <td className="py-1 text-right font-mono-nums">
                      {fmt(a.appliedAmount)}{a.appliedAmount < a.chargeAmount ? ' (part)' : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {held > 0 && (
            <p className="text-xs" data-payment-held="">
              {cur()} {fmt(held)} is held on account: paid ahead of anything billed so far.
            </p>
          )}
        </section>

        <section className="space-y-1">
          <h3 className="text-sm font-semibold text-foreground">In the books</h3>
          {p.journal.length === 0 && (
            <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>Not posted to the books.</p>
          )}
          {p.journal.map((j) => (
            <a key={`${j.accountCode}-${j.amount}`} href={`/books?account=${j.accountCode}`}
               className="flex justify-between text-xs py-0.5" style={{ color: 'var(--foreground)' }}>
              <span>{j.accountCode} {j.accountName}</span>
              <span className="font-mono-nums">{j.amount >= 0 ? `Dr ${fmt(j.amount)}` : `Cr ${fmt(-j.amount)}`}</span>
            </a>
          ))}
        </section>

        <section className="space-y-1">
          <h3 className="text-sm font-semibold text-foreground">At the bank</h3>
          {p.bank ? (
            <p className="text-xs" data-payment-bank="">
              Matched to {p.bank.accountName}, {p.bank.txnDate}: {p.bank.description}
              {p.bank.reference ? ` (${p.bank.reference})` : ''}, {cur()} {fmt(p.bank.amount)}.
            </p>
          ) : (
            <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
              {p.method === 'CASH' || p.method === 'CONTRA'
                ? 'No bank line: it was not paid into the bank.'
                : <>Not matched to a bank statement line yet. <a href="/books?tab=recs" style={{ color: 'var(--primary)' }}>Open the bank reconciliation</a> to match it.</>}
            </p>
          )}
        </section>

        {p.evidenceUrl && (
          <a href={p.evidenceUrl} target="_blank" rel="noreferrer" className="text-xs" style={{ color: 'var(--primary)' }}>
            Open the proof of payment
          </a>
        )}
      </div>
    </DetailDrawer>
  );
}
