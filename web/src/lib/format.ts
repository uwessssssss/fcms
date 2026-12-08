/**
 * Litres, dates and times, written one way on every screen.
 *
 * Read off CI's phone screenshots in December 2026: an idle forecourt showed
 * "0.0k L dispensed", and one drawer wrote "12/6/2026, 3:02:00 PM" beside
 * "2026-12-06". East Africa writes the day first; a figure under a thousand
 * is not "0.0k". tools/check_frontend.py refuses the hand-written forms.
 *
 * Money is lib/currency's money(), which writes the currency itself.
 */

const LOCALE = 'en-GB';

/** "16,183.8 L". A missing figure is a dash, never zero. */
export function litres(n: number | null | undefined, places = 1): string {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '—';
  return `${Number(n).toLocaleString(LOCALE, { maximumFractionDigits: places })} L`;
}

/** For a chart axis or a narrow tile: "850 L", "12.4k L", "1.2M L". */
export function litresShort(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '—';
  const v = Number(n);
  const a = Math.abs(v);
  if (a >= 1_000_000) return `${(v / 1_000_000).toLocaleString(LOCALE, { maximumFractionDigits: 1 })}M L`;
  if (a >= 10_000) return `${(v / 1000).toLocaleString(LOCALE, { maximumFractionDigits: 1 })}k L`;
  return `${v.toLocaleString(LOCALE, { maximumFractionDigits: 0 })} L`;
}

/** A plain number for a chart axis: "850", "12.4k", "1.2M". */
export function countShort(n: number): string {
  const a = Math.abs(n);
  if (a >= 1_000_000) return `${(n / 1_000_000).toLocaleString(LOCALE, { maximumFractionDigits: 1 })}M`;
  if (a >= 1_000) return `${(n / 1000).toLocaleString(LOCALE, { maximumFractionDigits: 1 })}k`;
  return n.toLocaleString(LOCALE, { maximumFractionDigits: 0 });
}

function asDate(v: string | number | Date | null | undefined): Date | null {
  if (v === null || v === undefined || v === '') return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "6 Dec 2026, 15:02". In this device's clock. */
export function dateTime(v: string | number | Date | null | undefined): string {
  const d = asDate(v);
  if (!d) return '—';
  return d.toLocaleString(LOCALE, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}

/**
 * "6 Dec 2026". A bare business date ("2026-12-06") is a day, not an instant:
 * it is written as that day wherever the device is.
 */
export function dateOnly(v: string | number | Date | null | undefined): string {
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const [y, m, d] = v.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  }
  const d = asDate(v);
  if (!d) return '—';
  return d.toLocaleDateString(LOCALE, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** "15:02". */
export function timeOnly(v: string | number | Date | null | undefined): string {
  const d = asDate(v);
  if (!d) return '—';
  return d.toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit', hour12: false });
}
