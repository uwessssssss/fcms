/**
 * The company's currency. A company is created in one country of East Africa
 * and keeps its books in one currency (Uganda shillings, Kenya shillings, ...,
 * or US dollars). Sign-in (/api/auth/me) says which; every screen writes money
 * with cur() rather than a currency it assumed. The screens had "UGX" written
 * into them 181 times.
 *
 * Kept for the browser session, like the working site, so a reload before
 * /me answers does not flash the wrong currency.
 */
const KEY = 'fcms_currency';

let code: string =
  (typeof window !== 'undefined' && window.sessionStorage?.getItem(KEY)) || 'UGX';

/** The company's currency code: 'UGX', 'KES', 'TZS', 'RWF', 'BIF', 'SSP', 'CDF' or 'USD'. */
export function cur(): string {
  return code;
}

/** Set from sign-in; cleared at sign-out. */
export function setCurrency(next: string | null | undefined): void {
  code = (next || 'UGX').toUpperCase();
  try {
    if (typeof window !== 'undefined') {
      if (next) window.sessionStorage.setItem(KEY, code);
      else window.sessionStorage.removeItem(KEY);
    }
  } catch { /* private mode: the default stands */ }
}

/**
 * Places after the point the currency is written with. Shillings and francs
 * here are counted whole; Kenya and Tanzania shillings, South Sudanese pounds,
 * Congolese francs and dollars carry cents.
 */
export function moneyPlaces(currency: string = code): number {
  return ['UGX', 'RWF', 'BIF'].includes(currency) ? 0 : 2;
}

/**
 * An amount in a NAMED currency, for the few screens that show more than the
 * company's own (the group view, 1090): "USD 1,250.50", "CDF 2,300.00".
 */
export function moneyIn(amount: number | null | undefined, currency: string, places: number = moneyPlaces(currency)): string {
  const n = Number(amount ?? 0);
  return `${currency} ${n.toLocaleString('en-UG', { minimumFractionDigits: places, maximumFractionDigits: places })}`;
}

/** An amount in the company's currency: "KES 1,250.50", "UGX 1,250". */
export function money(amount: number | null | undefined, places: number = moneyPlaces()): string {
  const n = Number(amount ?? 0);
  return `${code} ${n.toLocaleString('en-UG', { minimumFractionDigits: places, maximumFractionDigits: places })}`;
}
