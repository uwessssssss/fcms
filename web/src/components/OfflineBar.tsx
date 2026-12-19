'use client';
import React, { useCallback, useEffect, useState } from 'react';
import { sendOutbox } from '@/lib/api';
import { timeOnly } from '@/lib/format';
import {
  currentStaff, discard, readOutbox, OUTBOX_EVENT, OUTBOX_SENT_EVENT, STALE_EVENT, type OutboxEntry,
} from '@/lib/outbox';

const time = (iso: string) => timeOnly(iso);

/**
 * The connection, and what waits on this device (lib/outbox). Shown only
 * when there is something to say: offline, entries waiting, or entries the
 * server refused when they arrived.
 */
export default function OfflineBar() {
  const [online, setOnline] = useState(true);
  const [entries, setEntries] = useState<OutboxEntry[]>([]);
  const [staleAt, setStaleAt] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);

  const refresh = useCallback(() => setEntries(readOutbox()), []);

  const send = useCallback(async () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (!readOutbox().some((e) => e.state === 'waiting')) return;
    setSending(true);
    try {
      const r = await sendOutbox();
      if (r.sent > 0) window.dispatchEvent(new Event(OUTBOX_SENT_EVENT));
      if (r.sent > 0 || !r.stoppedBy) setStaleAt(null);
    } finally {
      setSending(false);
      refresh();
    }
  }, [refresh]);

  useEffect(() => {
    setOnline(navigator.onLine);
    refresh();
    const up = () => { setOnline(true); void send(); };
    const down = () => setOnline(false);
    const stale = (e: Event) => setStaleAt((e as CustomEvent<string>).detail ?? new Date().toISOString());
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    window.addEventListener(OUTBOX_EVENT, refresh);
    window.addEventListener('storage', refresh); // another tab
    window.addEventListener(STALE_EVENT, stale);
    void send();
    // navigator.onLine can say "online" on a dead line: try again now and then
    const t = window.setInterval(() => void send(), 30_000);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
      window.removeEventListener(OUTBOX_EVENT, refresh);
      window.removeEventListener('storage', refresh);
      window.removeEventListener(STALE_EVENT, stale);
      window.clearInterval(t);
    };
  }, [refresh, send]);

  const me = currentStaff().id;
  const mine = entries.filter((e) => e.state === 'waiting' && e.staffId === me);
  const theirs = entries.filter((e) => e.state === 'waiting' && e.staffId !== me);
  const refused = entries.filter((e) => e.state === 'refused');
  if (online && !staleAt && entries.length === 0) return null;

  const tone = refused.length > 0 ? 'var(--danger)' : 'var(--warning)';
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

  return (
    <div role="status" aria-live="polite" data-offline-bar
         className="px-4 sm:px-6 lg:px-8 py-2 text-xs border-b"
         style={{ background: `color-mix(in srgb, ${tone} 10%, var(--background))`, borderColor: `color-mix(in srgb, ${tone} 30%, transparent)` }}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 max-w-screen-2xl mx-auto">
        {!online && (
          <span className="font-semibold text-foreground">
            No connection. Entries for the open shift are saved on this device and sent when it is back.
            Opening, closing or approving a shift and receiving a truck need the connection.
          </span>
        )}
        {online && staleAt && (
          <span className="text-foreground">Showing what was loaded at {time(staleAt)}: the server is not answering.</span>
        )}
        {mine.length > 0 && (
          <span className="text-foreground" data-outbox-waiting={mine.length}>
            {plural(mine.length, 'entry is', 'entries are')} waiting to send.
          </span>
        )}
        {theirs.length > 0 && (
          <span className="text-foreground">
            {plural(theirs.length, 'entry', 'entries')} made by {theirs[0].staffName ?? 'someone else'} wait for them to sign in on this device.
          </span>
        )}
        {refused.length > 0 && (
          <span className="font-semibold" style={{ color: 'var(--danger)' }} data-outbox-refused={refused.length}>
            The server refused {plural(refused.length, 'entry', 'entries')} when {refused.length === 1 ? 'it' : 'they'} arrived.
          </span>
        )}
        <span className="flex-1" />
        {mine.length > 0 && online && (
          <button type="button" disabled={sending} onClick={() => void send()}
                  className="px-2 py-1 rounded-md font-semibold"
                  style={{ background: 'color-mix(in srgb, var(--primary) 14%, transparent)', color: 'var(--primary)' }}>
            {sending ? 'Sending…' : 'Send now'}
          </button>
        )}
        {entries.length > 0 && (
          <button type="button" onClick={() => setOpen((o) => !o)} className="px-2 py-1 rounded-md underline text-foreground">
            {open ? 'Hide' : 'Show'} {entries.length === 1 ? 'it' : 'them'}
          </button>
        )}
      </div>
      {open && entries.length > 0 && (
        <ul className="mt-2 space-y-1 max-w-screen-2xl mx-auto">
          {entries.map((e) => (
            <li key={e.key} className="flex flex-wrap items-start gap-2 rounded-md px-2 py-1"
                style={{ background: 'var(--card)' }}>
              <span className="font-semibold text-foreground">{e.label}</span>
              <span style={{ color: 'var(--muted-foreground)' }}>
                saved {time(e.savedAt)}{e.staffName ? ` by ${e.staffName}` : ''}
              </span>
              {e.state === 'refused' && e.refusal && (
                <span className="basis-full" style={{ color: 'var(--danger)' }}>{e.refusal.message}</span>
              )}
              {e.state === 'refused' && (
                confirm === e.key ? (
                  <span className="flex gap-2">
                    <span className="text-foreground">Discard it? It is not in the books.</span>
                    <button type="button" className="underline" style={{ color: 'var(--danger)' }}
                            onClick={() => { discard(e.key); setConfirm(null); }}>
                      Yes, discard
                    </button>
                    <button type="button" className="underline text-foreground" onClick={() => setConfirm(null)}>Keep</button>
                  </span>
                ) : (
                  <button type="button" className="underline" style={{ color: 'var(--danger)' }}
                          onClick={() => setConfirm(e.key)}>
                    Discard
                  </button>
                )
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
