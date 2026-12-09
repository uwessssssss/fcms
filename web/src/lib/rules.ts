/**
 * Where a trading-policy rule is shown: Management reports, Rules in force,
 * opened at that rule. `key` is a GET /api/v1/settings key, as an alert's
 * ruleKey carries it.
 */
export function ruleHref(key: string): string {
  return `/management-reports?tab=rules&rule=${encodeURIComponent(key)}`;
}
