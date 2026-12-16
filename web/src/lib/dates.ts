/**
 * Dates as the station means them.
 *
 * `new Date().toISOString().slice(0, 10)` -- used for "today" in 26 places --
 * is the date in UTC. Kampala is UTC+3, so from midnight to 03:00 it said
 * YESTERDAY. And a business day starts at 06:00 (site.day_starts_at), so from
 * 03:00 to 06:00 it was wrong the other way: those hours belong to the
 * previous business day. A car wash rung up at 01:00, a deposit banked on the
 * night shift, a depot's "loads today" -- all dated by accident.
 *
 * The browser is assumed to be in the station's timezone (Kampala and Nairobi
 * are both UTC+3). A site whose day starts at another hour passes it in.
 */
export const DAY_STARTS_AT_HOUR = 6;

function ymd(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

// The working site's clock, from GET /api/auth/me: its timezone and the hour
// its business day starts. Kept per tab, like the currency (lib/currency).
// The browser's own clock was assumed to be the station's; with stations in
// Juba (UTC+2) and Kinshasa (UTC+1), and devices left on UTC, it was not
// (CI, 16 Dec 2026: a truck delivered at 07:37 in Kampala, on 16 Dec, missing
// from a statement that a UTC browser said ended on the 15th).
const CLOCK_KEY = 'fcms_clock';

interface SiteClock { timeZone: string | null; startsAtMinutes: number }

export function setSiteClock(timeZone: string | null | undefined, dayStartsAt: string | null | undefined): void {
  try {
    if (typeof window === 'undefined') return;
    if (!timeZone) { window.sessionStorage.removeItem(CLOCK_KEY); return; }
    const [h, m] = (dayStartsAt || '06:00').split(':').map(Number);
    const clock: SiteClock = { timeZone, startsAtMinutes: (h || 0) * 60 + (m || 0) };
    window.sessionStorage.setItem(CLOCK_KEY, JSON.stringify(clock));
  } catch { /* storage refused: the browser's clock stands */ }
}

export function siteClock(): SiteClock {
  try {
    const raw = typeof window !== 'undefined' ? window.sessionStorage.getItem(CLOCK_KEY) : null;
    if (raw) return JSON.parse(raw) as SiteClock;
  } catch { /* fall through */ }
  return { timeZone: null, startsAtMinutes: DAY_STARTS_AT_HOUR * 60 };
}

/** A date as yyyy-mm-dd on a named timezone's calendar. */
function ymdIn(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

/**
 * The business date now, on the SITE's clock: its time, less the start of its
 * business day. An hour or a timezone passed in wins (tests, and a site other
 * than the working one); without a site clock, the browser's.
 */
export function businessToday(dayStartsAtHour?: number, now: Date = new Date(), timeZone?: string): string {
  const clock = siteClock();
  const startMs = (dayStartsAtHour != null ? dayStartsAtHour * 60 : clock.startsAtMinutes) * 60_000;
  const tz = timeZone ?? clock.timeZone;
  const shifted = new Date(now.getTime() - startMs);
  return tz ? ymdIn(shifted, tz) : ymd(shifted);
}

/** The local calendar date -- for things a person names by the calendar, like a file. */
export function localDate(now: Date = new Date()): string {
  return ymd(now);
}

/** The first day of the month a date falls in. */
export function monthStartOf(date: string): string {
  return date.slice(0, 8) + '01';
}

/** A date some days before another (both yyyy-mm-dd, read as calendar dates). */
export function daysBefore(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

/** The first and last day of the month before the one a date falls in. */
export function previousMonthOf(date: string): { from: string; to: string } {
  const last = daysBefore(monthStartOf(date), 1);
  return { from: monthStartOf(last), to: last };
}
