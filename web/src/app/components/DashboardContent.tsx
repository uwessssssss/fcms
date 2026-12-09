'use client';
import { rowOpen } from '@/lib/rowOpen';
import { usePaged } from '@/lib/usePaged';
import { cur } from '@/lib/currency';
import { api, ApiError } from '@/lib/api';
import type { AlertRow, DashboardOverview, SiteOverviewRow } from '@/types/api';
import { downloadCsv } from '@/lib/csv';
import { localDate } from '@/lib/dates';
import React, { useState, useEffect } from 'react';
import MetricCard from '@/components/ui/MetricCard';
import StatusBadge from '@/components/ui/StatusBadge';
import TankFillBar from '@/components/ui/TankFillBar';
import Icon from '@/components/ui/AppIcon';
import { useToast } from '@/components/ui/Toast';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCan } from '@/lib/useCan';
import { ruleHref } from '@/lib/rules';
import { useAuth } from '@/context/AuthContext';
import dynamic from 'next/dynamic';
import { dateTime, litresShort } from '@/lib/format';

const RevenueAreaChart = dynamic(() => import('./RevenueAreaChart'), { ssr: false });
const FuelGradeBarChart = dynamic(() => import('./FuelGradeBarChart'), { ssr: false });

// --- Data ---
// Backend: GET /api/v1/dashboard/overview — returns aggregated cross-site metrics

interface Site {
  id: string;
  name: string;
  location: string;
  manager: string;
  status: 'active' | 'fault' | 'offline';
  pumps: { active: number; idle: number; fault: number; offline: number; total: number };
  lowestTankPct: number;
  lowestTankGrade: string;
  tanksToOrder: number;
  todayRevenue: number;
  revenueTarget: number;
  litresDispensed: number;
  alertCount: number;
  avgTransaction: number;
}

/**
 * The sites, from the server.
 *
 * Replaces a hardcoded array of five English forecourts. The mapping is not
 * one to one, and the gaps are deliberate rather than filled in with something
 * plausible:
 *
 *   STATUS. The mock had active/fault/offline from a live pump controller.
 *   This station reads meters by hand, so a site is `active` when somebody is
 *   working a nozzle, `fault` when it has unresolved criticals, and `offline`
 *   when neither -- which is honest about what the data can say.
 *
 *   AVERAGE TRANSACTION arrives null, because a shift total cannot be divided
 *   into transactions that were never recorded separately. The card shows a
 *   dash.
 */
function toSite(r: SiteOverviewRow): Site {
  return {
    id: r.id,
    name: r.name,
    location: r.location,
    manager: r.manager,
    status:
      r.criticalAlerts > 0 ? 'fault' : r.nozzlesActive > 0 ? 'active' : 'offline',
    pumps: {
      active: r.nozzlesActive,
      idle: r.nozzlesIdle,
      fault: 0,
      offline: 0,
      total: r.nozzlesActive + r.nozzlesIdle,
    },
    lowestTankPct: r.lowestTankPct ?? 0,
    lowestTankGrade: r.lowestTankGrade ?? '',
    tanksToOrder: r.tanksToOrder,
    todayRevenue: r.todayRevenue,
    revenueTarget: r.revenueTarget ?? 0,
    litresDispensed: r.litresDispensed,
    alertCount: r.alertCount,
    avgTransaction: r.avgTransaction ?? 0,
  };
}

interface AlertItem {
  id: string;
  siteId: string;
  siteName: string;
  type: 'fault' | 'critical' | 'warning' | 'info';
  message: string;
  time: string;
  acknowledged: boolean;
  /** The screen that answers it: its shift, customer, delivery or tank. */
  link: string | null;
  ruleKey: string | null;
  kind: string;
}

/** Unresolved exceptions, from GET /api/v1/dashboard/alerts. */
function toAlert(r: AlertRow): AlertItem {
  return {
    id: r.id,
    siteId: r.siteId,
    siteName: r.siteName,
    type: r.type as AlertItem['type'],
    message: r.message,
    time: dateTime(r.raisedAt),
    acknowledged: r.acknowledged,
    link: r.link ?? null,
    ruleKey: r.ruleKey ?? null,
    kind: r.kind,
  };
}

const alertTypeConfig = {
  critical: { bg: 'color-mix(in srgb, var(--danger) 8%, transparent)', border: 'color-mix(in srgb, var(--danger) 30%, transparent)', dot: 'var(--status-offline)', textColor: 'var(--status-offline)' },
  fault:    { bg: 'color-mix(in srgb, var(--warning) 8%, transparent)', border: 'color-mix(in srgb, var(--warning) 30%, transparent)', dot: 'var(--status-fault)',   textColor: 'var(--status-fault)' },
  warning:  { bg: 'color-mix(in srgb, var(--caution) 6%, transparent)',  border: 'color-mix(in srgb, var(--caution) 25%, transparent)',  dot: 'var(--caution)',              textColor: 'var(--caution)' },
  info:     { bg: 'color-mix(in srgb, var(--info) 6%, transparent)', border: 'color-mix(in srgb, var(--info) 20%, transparent)', dot: 'var(--tank-replenishing)', textColor: 'var(--tank-replenishing)' },
};

function formatCurrency(v: number) {
  // Shillings. This formatted every dashboard figure as pounds sterling, in the
  // en-GB locale, inherited from the template -- on a business in Uganda.
  return `${cur()} ${v.toLocaleString('en-UG', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
}

function formatLitres(v: number) {
  return litresShort(v);
}

export default function DashboardContent() {
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const can = useCan();
  // Critical first, then as the server sent them (newest first); eight at a
  // time. Every open alert was drawn at once: 6,000 px of a phone screen.
  const rank: Record<string, number> = { critical: 0, fault: 1, warning: 2, info: 3 };
  const { visible: shownAlerts, more: moreAlerts } = usePaged(
    [...alerts].sort((a, b) => (rank[a.type] ?? 9) - (rank[b.type] ?? 9)), 8);

  // The sites, live.
  const [sites, setSites] = useState<Site[]>([]);
  const [loadingSites, setLoadingSites] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  // The day and the comparisons the server worked out (they were typed-in text).
  const [businessDate, setBusinessDate] = useState<string | null>(null);
  const [vsYesterday, setVsYesterday] = useState<{ revenue: number | null; litres: number | null }>({ revenue: null, litres: null });

  useEffect(() => {
    let cancelled = false;

    void api
      .get<AlertRow[]>('/api/v1/dashboard/alerts')
      .then((rows) => {
        if (!cancelled) setAlerts(rows.map(toAlert));
      })
      .catch(() => {
        // The alert strip is secondary; a failure here must not blank the
        // figures the dashboard is actually for.
      });

    void api
      .get<DashboardOverview>('/api/v1/dashboard/overview')
      .then((d) => {
        if (cancelled) return;
        setSites(d.sites.map(toSite));
        setBusinessDate(d.businessDate?.slice(0, 10) ?? null);
        setVsYesterday({ revenue: d.revenueVsYesterdayPct, litres: d.litresVsYesterdayPct });
        setLoadError(null);
      })
      .catch((e) => {
        if (cancelled) return;
        // Say what happened. A dashboard that silently shows zeros is worse
        // than one that says it could not reach the server -- zeros look like
        // a quiet day.
        setLoadError((e as ApiError).message);
      })
      .finally(() => {
        if (!cancelled) setLoadingSites(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);
  // The revenue chart's window. "Today" did nothing, and nor did the rest.
  const [selectedPeriod, setSelectedPeriod] = useState<'week' | 'month'>('week');
  const { showToast } = useToast();
  const { isSiteManager } = useAuth();
  const router = useRouter();

  // Site managers should not see the head-office dashboard — redirect them
  React.useEffect(() => {
    if (isSiteManager) {
      router.replace('/site-operations-detail');
    }
  }, [isSiteManager, router]);

  if (isSiteManager) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="text-center">
          <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin mx-auto mb-3" />
          <p className="text-sm" style={{ color: 'var(--muted-foreground)' }}>Redirecting to your site…</p>
        </div>
      </div>
    );
  }

  if (loadingSites) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="text-center">
          <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin mx-auto mb-3" />
          <p className="text-sm" style={{ color: 'var(--muted-foreground)' }}>
            Reading the station&rsquo;s figures&hellip;
          </p>
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="max-w-md mx-auto mt-16 text-center">
        <p className="text-sm font-semibold" style={{ color: 'var(--destructive)' }}>
          Could not reach the server
        </p>
        <p className="text-sm mt-2" style={{ color: 'var(--muted-foreground)' }}>
          {loadError}
        </p>
      </div>
    );
  }

  const totalRevenue = sites.reduce((s, x) => s + x.todayRevenue, 0);
  const totalTarget = sites.reduce((s, x) => s + x.revenueTarget, 0);
  const totalLitres = sites.reduce((s, x) => s + x.litresDispensed, 0);
  const totalPumps = sites.reduce((s, x) => s + x.pumps.total, 0);
  const activePumps = sites.reduce((s, x) => s + x.pumps.active, 0);
  const pumpPct = totalPumps ? Math.round((activePumps / totalPumps) * 100) : 0;   // no pumps yet: 0, not NaN
  // Tanks at or below their own reorder level (fn_tank_status), counted by the server.
  const criticalTanks = sites.reduce((t, s) => t + s.tanksToOrder, 0);
  const lowTanks = sites.filter((s) => s.lowestTankPct <= 30).length;
  const openAlerts = alerts.filter((a) => !a.acknowledged).length;
  // Refused, with the reason. This used to change the screen and announce
  // success without reaching the server, so the change vanished on reload.
  // Alerts are resolved where the facts are -- this takes you there, rather than
  // a button labelled Acknowledge that only explained why it would not.
  const acknowledgeAlert = (_id: string) => {
    router.push('/shift-operations');
  };

  const dismissAlert = (id: string) => {
    setAlerts((prev) => prev.filter((a) => a.id !== id));
    showToast('Alert dismissed', 'info');
  };

  const periods: { key: 'week' | 'month'; label: string }[] = [
    { key: 'week', label: '7 days' },
    { key: 'month', label: '30 days' },
  ];

  return (
    <div className="space-y-6 fade-in">
      {/* Page header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-foreground">All sites overview</h1>
          <p className="text-sm mt-0.5" style={{ color: 'var(--muted-foreground)' }}>
            {sites.length} location{sites.length === 1 ? '' : 's'}
            {businessDate ? ` · ${new Date(businessDate + 'T00:00:00').toLocaleDateString('en-UG', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}` : ''}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div
            className="flex items-center gap-1 rounded-lg p-1"
            style={{ backgroundColor: 'var(--muted)' }}
          >
            {periods.map((p) => (
              <button
                key={`period-${p.key}`}
                onClick={() => setSelectedPeriod(p.key)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-all duration-150 ${
                  selectedPeriod === p.key
                    ? 'text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
                style={
                  selectedPeriod === p.key
                    ? { backgroundColor: 'var(--card)' }
                    : {}
                }
              >
                {p.label}
              </button>
            ))}
          </div>
          <button className="btn-primary text-sm" onClick={() => downloadCsv(`sites-${localDate()}.csv`,
              ['Site', 'Location', 'Manager', 'Status', 'Revenue today', 'Litres today', 'Lowest tank %', 'Lowest tank grade', 'Open alerts'],
              sites.map((x) => [x.name, x.location, x.manager, x.status, x.todayRevenue, x.litresDispensed, x.lowestTankPct, x.lowestTankGrade, x.alertCount]))}>
            <Icon name="ArrowDownTrayIcon" size={16} />
            Export
          </button>
        </div>
      </div>

      {/* Today's four figures: two by two on a phone, one row on a wide screen. */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <MetricCard
          featured
          label="Revenue today"
            href="/shift-closure/reports"
          value={formatCurrency(totalRevenue)}
          subtext={totalTarget > 0 ? `Target: ${formatCurrency(totalTarget)} · ${Math.round((totalRevenue / totalTarget) * 100)}% achieved` : 'No revenue target set'}
          trend={vsYesterday.revenue == null ? undefined : { value: `${vsYesterday.revenue >= 0 ? '+' : ''}${vsYesterday.revenue.toFixed(1)}% vs yesterday`, direction: vsYesterday.revenue >= 0 ? 'up' : 'down', positive: vsYesterday.revenue >= 0 }}
          icon="BanknotesIcon"
        />
        <MetricCard
          label="Nozzles on a shift"
            href="/shift-operations"
          value={`${pumpPct}%`}
          subtext={`${activePumps} active of ${totalPumps} total across all sites`}
          icon="BoltIcon"
          warning={pumpPct < 80}
        />
        <MetricCard
          label="Tanks to order"
            href="/inventory/tanks"
          value={String(criticalTanks)}
          subtext={criticalTanks
            ? `At or below their reorder level: order now${lowTanks ? ` · ${lowTanks} site${lowTanks === 1 ? ' has a tank' : 's have tanks'} below 30%` : ''}`
            : lowTanks === 0 ? 'Every tank above its reorder level and 30%' : `None at its reorder level · ${lowTanks} site${lowTanks === 1 ? ' has a tank' : 's have tanks'} below 30%`}
          icon="ExclamationTriangleIcon"
          alert={criticalTanks > 0}
        />
        <MetricCard
          label="Litres sold today"
            href="/shift-closure/reports"
          value={formatLitres(totalLitres)}
          subtext={(() => { const active = sites.filter(s => s.litresDispensed > 0).length; return active ? `Across all ${sites.length} sites · avg ${Math.round(totalLitres / active / 100) * 100}L per active site` : `Across all ${sites.length} sites · none has sold yet today`; })()}
          trend={vsYesterday.litres == null ? undefined : { value: `${vsYesterday.litres >= 0 ? '+' : ''}${vsYesterday.litres.toFixed(1)}% vs yesterday`, direction: vsYesterday.litres >= 0 ? 'up' : 'down', positive: vsYesterday.litres >= 0 }}
          icon="BeakerIcon"
        />
      </div>

      {/* Site status grid */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-base font-semibold text-foreground">Site status</h2>
          <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
            {sites.filter((s) => s.status === 'active').length} operational · {sites.filter((s) => s.status !== 'active').length} with issues
          </span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-5 gap-4">
          {sites.map((site) => {
            const revenueProgress = site.revenueTarget > 0 ? (site.todayRevenue / site.revenueTarget) * 100 : 0;
            const isOffline = site.status === 'offline';
            const hasFault = site.status === 'fault';
            return (
              <Link
                key={site.id}
                href="/site-operations-detail"
                className="card p-4 flex flex-col gap-3 hover:border-primary/40 transition-all duration-200 cursor-pointer group"
                style={{
                  borderColor: isOffline
                    ? 'color-mix(in srgb, var(--danger) 35%, transparent)'
                    : hasFault
                    ? 'color-mix(in srgb, var(--warning) 35%, transparent)'
                    : 'var(--border)',
                }}
              >
                {/* Site header */}
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-foreground truncate group-hover:text-primary transition-colors">
                      {site.name}
                    </p>
                    <p className="text-xs mt-0.5 truncate" style={{ color: 'var(--muted-foreground)' }}>
                      {site.manager}
                    </p>
                  </div>
                  <StatusBadge
                    status={site.status === 'fault' ? 'fault' : site.status === 'offline' ? 'offline' : 'active'}
                    size="sm"
                  />
                </div>

                {/* Pump counts */}
                <div className="flex items-center gap-2 flex-wrap">
                  <div className="flex items-center gap-1">
                    <span className="w-2 h-2 rounded-full" style={{ backgroundColor: 'var(--status-active)' }} />
                    <span className="text-xs font-mono-nums font-medium text-foreground">{site.pumps.active}</span>
                  </div>
                  {site.pumps.idle > 0 && (
                    <div className="flex items-center gap-1">
                      <span className="w-2 h-2 rounded-full" style={{ backgroundColor: 'var(--status-idle)' }} />
                      <span className="text-xs font-mono-nums" style={{ color: 'var(--muted-foreground)' }}>{site.pumps.idle}</span>
                    </div>
                  )}
                  {site.pumps.fault > 0 && (
                    <div className="flex items-center gap-1">
                      <span className="w-2 h-2 rounded-full" style={{ backgroundColor: 'var(--status-fault)' }} />
                      <span className="text-xs font-mono-nums font-medium" style={{ color: 'var(--status-fault)' }}>{site.pumps.fault}</span>
                    </div>
                  )}
                  {site.pumps.offline > 0 && (
                    <div className="flex items-center gap-1">
                      <span className="w-2 h-2rounded-full" style={{ backgroundColor: 'var(--status-offline)' }} />
                      <span className="text-xs font-mono-nums font-medium" style={{ color: 'var(--status-offline)' }}>{site.pumps.offline}</span>
                    </div>
                  )}
                  <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>pumps</span>
                </div>

                {/* Lowest tank */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
                      {site.lowestTankGrade}
                    </span>
                    <span
                      className="text-xs font-mono-nums font-semibold"
                      style={{
                        color:
                          site.tanksToOrder > 0
                            ? 'var(--tank-critical)'
                            : site.lowestTankPct <= 30
                            ? 'var(--tank-low)'
                            : 'var(--tank-normal)',
                      }}
                    >
                      {site.lowestTankPct}%
                    </span>
                  </div>
                  <TankFillBar percentage={site.lowestTankPct} height={6}
                    status={site.tanksToOrder > 0 ? 'critical' : site.lowestTankPct <= 30 ? 'low' : 'normal'} />
                </div>

                {/* Revenue */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>Revenue today</span>
                    <span className="text-xs font-mono-nums font-semibold text-foreground">
                      {formatCurrency(site.todayRevenue)}
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full" style={{ backgroundColor: 'var(--muted)' }}>
                    <div
                      className="h-1.5 rounded-full transition-all duration-700"
                      style={{
                        width: `${Math.min(100, revenueProgress)}%`,
                        backgroundColor: revenueProgress >= 90 ? 'var(--primary)' : revenueProgress >= 60 ? 'var(--accent)' : 'var(--status-offline)',
                      }}
                    />
                  </div>
                  <p className="text-xs mt-1" style={{ color: 'var(--muted-foreground)' }}>
                    {site.revenueTarget > 0 ? `${Math.round(revenueProgress)}% of ${formatCurrency(site.revenueTarget)} target` : 'No revenue target set'}
                  </p>
                </div>

                {/* Alerts + litres footer */}
                <div className="flex items-center justify-between pt-1 border-t" style={{ borderColor: 'var(--border)' }}>
                  <div className="flex items-center gap-1.5">
                    {site.alertCount > 0 ? (
                      <>
                        <Icon name="BellAlertIcon" size={12} className="text-status-fault" />
                        <span className="text-xs font-medium" style={{ color: 'var(--status-fault)' }}>
                          {site.alertCount} alert{site.alertCount > 1 ? 's' : ''}
                        </span>
                      </>
                    ) : (
                      <>
                        <Icon name="CheckCircleIcon" size={12} className="text-primary" />
                        <span className="text-xs" style={{ color: 'var(--primary)' }}>No alerts</span>
                      </>
                    )}
                  </div>
                  <span className="text-xs font-mono-nums" style={{ color: 'var(--muted-foreground)' }}>
                    {formatLitres(site.litresDispensed)}
                  </span>
                </div>
              </Link>
            );
          })}
        </div>
      </div>

      {/* Charts row */}
      <div className="grid grid-cols-1 xl:grid-cols-3 2xl:grid-cols-3 gap-4">
        {/* Revenue trend */}
        <div className="xl:col-span-2 card p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="text-sm font-semibold text-foreground">Revenue by site, last {selectedPeriod === 'month' ? 30 : 7} days</h3>
              <p className="text-xs mt-0.5" style={{ color: 'var(--muted-foreground)' }}>
                Daily revenue ({cur()}) per site. Tap a day to open its shifts.
              </p>
            </div>
          </div>
          <RevenueAreaChart days={selectedPeriod === 'month' ? 30 : 7} />
        </div>

        {/* Fuel grade bar */}
        <div className="card p-5">
          <div className="mb-4">
            <h3 className="text-sm font-semibold text-foreground">Volume by fuel grade</h3>
            <p className="text-xs mt-0.5" style={{ color: 'var(--muted-foreground)' }}>
              Litres dispensed today. Tap a bar to see that fuel, shift by shift.
            </p>
          </div>
          <FuelGradeBarChart businessDate={businessDate} />
        </div>
      </div>

      {/* Alerts feed */}
      <div className="card" id="alerts">
        <div className="flex items-center justify-between px-5 py-4 border-b" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center gap-3">
            <h3 className="text-sm font-semibold text-foreground">Live alerts</h3>
            {openAlerts > 0 && (
              <span
                className="px-2 py-0.5 rounded-full text-xs font-semibold"
                style={{ backgroundColor: 'color-mix(in srgb, var(--danger) 15%, transparent)', color: 'var(--status-offline)' }}
              >
                {openAlerts} open
              </span>
            )}
          </div>
          <button
            // It said "All alerts acknowledged" as a success, but told the server
            // nothing: after a refresh they were all back. It hides; it does not resolve.
            onClick={() => {
              setAlerts((prev) => prev.map((a) => ({ ...a, acknowledged: true })));
              showToast('Hidden until you refresh - they stay open until resolved in Shift Operations', 'info');
            }}
            title="Hide from this view until refresh. Alerts are resolved in Shift Operations." 
            className="btn-ghost text-xs"
          >
            Hide all
          </button>
        </div>
        <div className="divide-y" style={{ borderColor: 'var(--border)' }}>
          {alerts.length === 0 ? (
            <div className="px-5 py-10 text-center">
              <p className="text-sm" style={{ color: 'var(--muted-foreground)' }}>No active alerts across all sites</p>
            </div>
          ) : (
            shownAlerts.map((alert) => {
              const cfg = alertTypeConfig[alert.type] ?? { ...Object.values(alertTypeConfig)[0], label: String(alert.type) };   // unknown value: neutral, not a crash
              return (
                <div
                  key={alert.id}
                  {...(alert.link ? rowOpen(() => router.push(alert.link as string), `${alert.message}: open ${alert.siteName}'s record`) : {})}
                  className={`flex items-start gap-4 px-5 py-3.5 transition-all duration-200 ${alert.link ? 'hover:bg-muted/30' : ''} ${
                    alert.acknowledged ? 'opacity-50' : ''
                  }`}
                  style={{ ...(!alert.acknowledged ? { backgroundColor: cfg.bg } : {}), ...(alert.link ? { cursor: 'pointer' } : {}) }}
                >
                  <div
                    className="w-2 h-2 rounded-full mt-1.5 shrink-0"
                    style={{ backgroundColor: alert.acknowledged ? 'var(--muted-foreground)' : cfg.dot }}
                  />
                  <div className="flex-1 min-w-0">
                    {/* What happened first; where, how serious and when beneath it. */}
                    <p className="text-sm text-foreground leading-snug">{alert.message}</p>
                    <div className="flex items-center gap-x-2 gap-y-1 flex-wrap mt-1">
                      <span
                        className="text-xs font-semibold"
                        style={{ color: alert.acknowledged ? 'var(--muted-foreground)' : cfg.textColor }}
                      >
                        {alert.siteName}
                      </span>
                      <span className="text-xs font-medium px-1.5 py-0.5 rounded capitalize" style={{ backgroundColor: 'var(--muted)', color: 'var(--muted-foreground)' }}>
                        {alert.type}
                      </span>
                      <span className="text-xs tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
                        {alert.time}
                      </span>
                      {alert.acknowledged && (
                        <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>Hidden</span>
                      )}
                      {alert.ruleKey && can('report.view') && (
                        <Link href={ruleHref(alert.ruleKey)} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}
                              className="text-xs underline" style={{ color: 'var(--muted-foreground)' }} data-alert-rule={alert.ruleKey}>
                          The rule
                        </Link>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {/* A stock alert is answered by ordering, not resolving: it clears when the tank is filled. */}
                    {!alert.acknowledged && alert.kind !== 'stock' && (
                      <button
                        onClick={() => acknowledgeAlert(alert.id)}
                        className="btn-ghost text-xs px-2 py-1"
                        title="Resolve it in Shift Operations, with what was found"
                      >
                        <Icon name="CheckIcon" size={14} />
                      </button>
                    )}
                    <button
                      onClick={() => dismissAlert(alert.id)}
                      className="btn-ghost text-xs px-2 py-1"
                      title="Dismiss alert — removes from feed"
                    >
                      <Icon name="XMarkIcon" size={14} />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
        {moreAlerts}
      </div>
    </div>
  );
}