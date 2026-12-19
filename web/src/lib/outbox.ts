/**
 * Entries saved on this device while there is no connection, sent when it
 * comes back (status review of 19 Dec 2026, item 1).
 *
 * WHAT IS KEPT. Only what a forecourt records during an OPEN shift and can
 * safely send later: credit sales, shop sales, pump tests, own use, spot dips,
 * cash drops and discounts. Each is a new record with nothing on the server
 * to overwrite, so sending it late changes no one else's work. Opening,
 * closing and approving a shift, receiving a truck, a handover and clearing
 * an alert are NOT kept: each needs the server's figures at that moment, and
 * the screen says so when the connection is down.
 *
 * NEVER TWICE. Every entry carries the Idempotency-Key the screen gave it. The
 * server keeps that key (IdempotencyMiddleware), so a send whose reply was
 * lost, or a second tab sending the same entry, is recorded once.
 *
 * REFUSALS ARE SHOWN, NOT DROPPED. The server still checks everything when the
 * entry arrives: a shift closed meanwhile (SHIFT_NOT_OPEN), a voucher already
 * billed, a pump that could not have delivered it. A refused entry stays on
 * this device with the server's reason until someone deals with it and
 * discards it. Nothing is silently overwritten or lost.
 *
 * WHOSE IT IS. An entry is sent only under the session of the person who made
 * it, so "recorded by" stays true on a shared office machine; anyone else's
 * waits for them to sign in.
 */

export interface OutboxEntry {
  key: string;
  method: 'POST';
  path: string;
  body: unknown;
  label: string;
  siteId: string | null;
  staffId: string | null;
  staffName: string | null;
  savedAt: string;
  state: 'waiting' | 'refused';
  attempts: number;
  refusal?: { code: string; message: string; at: string };
}

const STORE = 'fcms_outbox_v1';
export const OUTBOX_EVENT = 'fcms:outbox-changed';
/** Raised after waiting entries reach the server, so an open screen reloads. */
export const OUTBOX_SENT_EVENT = 'fcms:outbox-sent';

/** The writes that may wait for the connection, and what to call them. */
const KEEPABLE: { re: RegExp; label: string; when?: (body: unknown) => boolean }[] = [
  { re: /^\/api\/credit\/shifts\/[0-9a-f-]{36}\/sales$/i, label: 'Credit sale' },
  { re: /^\/api\/dry-stock\/shifts\/[0-9a-f-]{36}\/sales$/i, label: 'Shop sale' },
  { re: /^\/api\/forecourt\/shifts\/[0-9a-f-]{36}\/pump-tests$/i, label: 'Pump test' },
  { re: /^\/api\/forecourt\/shifts\/[0-9a-f-]{36}\/own-use$/i, label: 'Own use' },
  { re: /^\/api\/shifts\/[0-9a-f-]{36}\/cash-drops$/i, label: 'Cash drop' },
  { re: /^\/api\/ops\/shifts\/[0-9a-f-]{36}\/discounts$/i, label: 'Discount' },
  {
    re: /^\/api\/forecourt\/dips$/i,
    label: 'Spot dip',
    // Only a spot check: a dip for an opening or a close belongs to that step.
    when: (b) => (b as { context?: string } | null)?.context === 'SPOT_CHECK',
  },
];

export function keepableLabel(method: string, path: string, body: unknown): string | null {
  if (method !== 'POST') return null;
  const bare = path.split('?')[0];
  if (path.includes('?')) return null; // a write that names its shift in the query belongs to a step
  const k = KEEPABLE.find((x) => x.re.test(bare) && (!x.when || x.when(body)));
  return k ? k.label : null;
}

function hasStorage(): boolean {
  try {
    return typeof window !== 'undefined' && !!window.localStorage;
  } catch {
    return false;
  }
}

export function readOutbox(): OutboxEntry[] {
  if (!hasStorage()) return [];
  try {
    const raw = window.localStorage.getItem(STORE);
    const list = raw ? (JSON.parse(raw) as OutboxEntry[]) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function writeOutbox(list: OutboxEntry[]): void {
  if (!hasStorage()) return;
  window.localStorage.setItem(STORE, JSON.stringify(list));
  window.dispatchEvent(new Event(OUTBOX_EVENT));
}

/** Who is signed in on this device, from what AuthContext keeps. */
export function currentStaff(): { id: string | null; name: string | null } {
  if (!hasStorage()) return { id: null, name: null };
  try {
    const raw = window.localStorage.getItem('forecourt_auth_user');
    const u = raw ? (JSON.parse(raw) as { staffId?: string; name?: string }) : null;
    return { id: u?.staffId ?? null, name: u?.name ?? null };
  } catch {
    return { id: null, name: null };
  }
}

/** Kept on this device, or null when the device cannot keep it (no storage, full). */
export function keep(e: Omit<OutboxEntry, 'savedAt' | 'state' | 'attempts' | 'staffId' | 'staffName'>): OutboxEntry | null {
  if (!hasStorage()) return null;
  const who = currentStaff();
  const entry: OutboxEntry = {
    ...e,
    staffId: who.id,
    staffName: who.name,
    savedAt: new Date().toISOString(),
    state: 'waiting',
    attempts: 0,
  };
  const list = readOutbox().filter((x) => x.key !== e.key); // the same save, kept once
  list.push(entry);
  try {
    writeOutbox(list);
  } catch {
    return null; // storage full: say so rather than claim it was kept
  }
  return entry;
}

export function discard(key: string): void {
  writeOutbox(readOutbox().filter((x) => x.key !== key));
}

export interface SendResult {
  sent: number;
  refused: number;
  waiting: number;
  stoppedBy?: 'no-connection' | 'signed-out';
}

let sending: Promise<SendResult> | null = null;

/**
 * Send what is waiting, oldest first, one at a time so the server sees them
 * in the order they were made. Stops at the first lost connection.
 */
export function sendWaiting(send: (e: OutboxEntry) => Promise<Response>): Promise<SendResult> {
  if (sending) return sending;
  sending = (async () => {
    const me = currentStaff().id;
    let sent = 0;
    let refused = 0;
    let stoppedBy: SendResult['stoppedBy'];
    for (const e of readOutbox()) {
      if (e.state !== 'waiting') continue;
      if (!me || e.staffId !== me) continue; // theirs waits for them
      let res: Response;
      try {
        res = await send(e);
      } catch {
        stoppedBy = 'no-connection';
        bump(e.key);
        break;
      }
      if (res.ok) {
        discard(e.key);
        sent++;
        continue;
      }
      if (res.status === 401) {
        stoppedBy = 'signed-out';
        break;
      }
      if (res.status >= 500) {
        stoppedBy = 'no-connection'; // the server is not answering properly: try later
        bump(e.key);
        break;
      }
      let code = 'REFUSED';
      let message = `The server refused it (${res.status}).`;
      try {
        const p = (await res.json()) as { code?: string; message?: string };
        code = p.code ?? code;
        message = p.message ?? message;
      } catch {
        // keep the plain words
      }
      // The same entry already went in from another tab or an earlier send.
      if (code === 'IDEMPOTENCY_KEY_REUSED') {
        discard(e.key);
        sent++;
        continue;
      }
      refuse(e.key, code, message);
      refused++;
    }
    const waiting = readOutbox().filter((x) => x.state === 'waiting').length;
    return { sent, refused, waiting, stoppedBy };
  })().finally(() => {
    sending = null;
  });
  return sending;
}

function bump(key: string): void {
  writeOutbox(readOutbox().map((x) => (x.key === key ? { ...x, attempts: x.attempts + 1 } : x)));
}

function refuse(key: string, code: string, message: string): void {
  writeOutbox(
    readOutbox().map((x) =>
      x.key === key ? { ...x, state: 'refused', refusal: { code, message, at: new Date().toISOString() } } : x,
    ),
  );
}

/**
 * The last good answer to the reads a forecourt screen needs while it records,
 * so the screen still opens when the connection drops. Kept for this tab only
 * (sessionStorage), like the sign-in, and cleared at sign-out: a shared office
 * machine does not keep one person's figures for the next.
 */
const READS_STORE = 'fcms_reads_v1';
export const STALE_EVENT = 'fcms:showing-saved-reads';
const READABLE: RegExp[] = [
  /^\/api\/auth\/me$/,
  /^\/api\/shifts\/current$/,
  /^\/api\/shifts\?days=\d+$/,
  /^\/api\/shifts\/[0-9a-f-]{36}$/i,
  /^\/api\/shifts\/[0-9a-f-]{36}\/cash-drops$/i,
  /^\/api\/admin\/equipment$/,
  /^\/api\/admin\/staff$/,
  /^\/api\/rosters$/,
  /^\/api\/credit\/customers$/,
  /^\/api\/dry-stock\/items$/,
  /^\/api\/credit\/shifts\/[0-9a-f-]{36}\/sales$/i,
  /^\/api\/dry-stock\/shifts\/[0-9a-f-]{36}\/sales$/i,
  /^\/api\/forecourt\/exceptions\?shiftId=[0-9a-f-]{36}&openOnly=true$/i,
  /^\/api\/v1\/inventory\/tanks$/,
];

export function isReadable(path: string): boolean {
  return READABLE.some((r) => r.test(path));
}

function reads(): Record<string, { at: string; body: unknown }> {
  try {
    return JSON.parse(window.sessionStorage.getItem(READS_STORE) ?? '{}');
  } catch {
    return {};
  }
}

export function rememberRead(path: string, body: unknown): void {
  if (typeof window === 'undefined' || !isReadable(path)) return;
  try {
    const all = reads();
    all[path] = { at: new Date().toISOString(), body };
    window.sessionStorage.setItem(READS_STORE, JSON.stringify(all));
  } catch {
    // full or unavailable: the screen still works online
  }
}

export function savedRead(path: string): { at: string; body: unknown } | null {
  if (typeof window === 'undefined' || !isReadable(path)) return null;
  return reads()[path] ?? null;
}

export function forgetReads(): void {
  try {
    window.sessionStorage.removeItem(READS_STORE);
  } catch {
    // ignore
  }
}
