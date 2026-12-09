'use client';
import { cur } from '@/lib/currency';
import { api } from '@/lib/api';
import type {
  AlertRow,
  DashboardOverview,
  NozzleState,
  ShiftSalesPoint,
  SiteOperations,
  TankInventoryRow,
} from '@/types/api';
import { useRouter } from 'next/navigation';
import { rowOpen } from '@/lib/rowOpen';
import { useCan } from '@/lib/useCan';
import { ruleHref } from '@/lib/rules';
import Link from 'next/link';
import { useQueryParam } from '@/lib/useQueryParam';
import { downloadCsv } from '@/lib/csv';
import { localDate } from '@/lib/dates';
import React, { useState, useEffect } from 'react';
import StatusBadge from '@/components/ui/StatusBadge';
import TankFillBar from '@/components/ui/TankFillBar';
import Icon from '@/components/ui/AppIcon';
import { useToast } from '@/components/ui/Toast';
import { useAuth } from '@/context/AuthContext';
import dynamic from 'next/dynamic';

const ShiftSalesChart = dynamic(() => import('./ShiftSalesChart'), { ssr: false });
import { shiftName } from './ShiftSalesChart';
import { dateTime, timeOnly, litres } from '@/lib/format';

// Backend: GET /api/v1/sites/:siteId/operations — returns full site operational data

type PumpStatus = 'active' | 'idle' | 'fault' | 'offline' | 'maintenance';
type NozzleStatus = 'dispensing' | 'idle' | 'fault' | 'disabled';
type TankStatus = 'normal' | 'low' | 'critical' | 'replenishing';

interface Nozzle {
  id: string;
  code: string;
  attendantName: string | null;
  grade: string;
  gradeCode: string;
  status: NozzleStatus;
  litresDispensedToday: number;
  lastTransaction: string;
  pricePerLitre: number;
}

interface Pump {
  id: string;
  number: number;
  status: PumpStatus;
  nozzles: Nozzle[];
  totalLitresToday: number;
  totalRevToday: number;
  lastActive: string;
}

interface Tank {
  id: string;
  grade: string;
  gradeCode: string;
  capacityLitres: number;
  currentLitres: number;
  fillPct: number;
  status: TankStatus;
  drawRateLPH: number;
  hoursToEmpty: number | null;
  lastDelivery: string;
  nextDelivery: string | null;
}


interface SiteAlert {
  id: string;
  type: 'critical' | 'fault' | 'warning' | 'info';
  message: string;
  time: string;
  acknowledged: boolean;
  source: string;
  /** The record behind the alert: its shift, tank, delivery or customer. */
  link?: string | null;
  ruleKey?: string | null;
  kind?: string;
}

// Site-specific data keyed by site name
/**
 * One site's floor, assembled from three endpoints.
 *
 * The mock kept a whole site -- pumps, tanks, transactions, alerts -- in one
 * object keyed by site NAME. The live version asks three questions of three
 * endpoints that already answer them for other screens, so this floor cannot
 * disagree with the tank screen or the alert list about the same site.
 *
 * TRANSACTIONS ARE EMPTY, and deliberately. A station reading meters by hand
 * has no per-transaction record: there is a meter that moved and a shift that
 * totalled it. An itemised list of sales would have to be invented, and a
 * fabricated till roll is the worst thing this screen could show -- it looks
 * exactly like evidence.
 */
type SiteData = {
  siteName: string;
  siteCode: string;
  location: string;
  manager: string;
  status: 'active' | 'fault' | 'offline';
  pumps: Pump[];
  tanks: Tank[];
  alerts: SiteAlert[];
};

const EMPTY_SITE: SiteData = {
  siteName: '',
  siteCode: '',
  location: '',
  manager: '',
  status: 'offline',
  pumps: [],
  tanks: [],
  alerts: [],
};

function toPumps(nozzles: NozzleState[]): Pump[] {
  const byPump = new Map<string, NozzleState[]>();
  for (const n of nozzles) {
    byPump.set(n.pumpCode, [...(byPump.get(n.pumpCode) ?? []), n]);
  }
  return Array.from(byPump.entries()).map(([code, ns], i) => ({
    id: code,
    number: Number(code.replace(/\D/g, '')) || i + 1,
    // Active when somebody is rostered on any of its nozzles. Without a pump
    // controller there is no fault or offline state to report, so none is
    // invented.
    status: ns.some((n) => n.status === 'active') ? 'active' : 'idle',
    nozzles: ns.map((n) => ({
      id: n.id,
      code: n.nozzleCode,
      attendantName: n.attendantName,
      grade: n.gradeName,
      gradeCode: n.gradeCode,
      status: n.status === 'active' ? 'dispensing' : 'idle',
      litresDispensedToday: n.todayLitres,
      lastTransaction: n.lastReadingAt
        ? timeOnly(n.lastReadingAt)
        : '—',
      pricePerLitre: n.todayLitres > 0 ? Math.round(n.todayRevenue / n.todayLitres) : 0,
    })) as Nozzle[],
    totalLitresToday: ns.reduce((a, n) => a + n.todayLitres, 0),
    totalRevToday: ns.reduce((a, n) => a + n.todayRevenue, 0),
    // The latest reading on any of its nozzles, as a time; it was the raw
    // ISO string, which would have read "Last: 2026-12-07T03:02:00Z".
    lastActive: (() => {
      const at = ns.map((n) => n.lastReadingAt).filter((x): x is string => !!x).sort().pop();
      return at ? `Last reading ${timeOnly(at)}` : 'No reading yet';
    })(),
  }));
}

function toSiteTank(r: TankInventoryRow): Tank {
  return {
    id: r.id,
    grade: r.grade,
    gradeCode: r.gradeCode,
    capacityLitres: r.capacityLitres,
    currentLitres: r.currentLitres,
    fillPct: r.fillPct,
    status: r.status as Tank['status'],
    drawRateLPH: r.drawRateLph ?? 0,
    // Null when nothing has sold: at no sales a tank does not run out. It was 0, shown as "0.0h".
    hoursToEmpty: r.hoursToEmpty && r.hoursToEmpty > 0 ? r.hoursToEmpty : null,
    lastDelivery: r.lastDelivery ? r.lastDelivery.slice(0, 10) : '—',
    nextDelivery: null,
  } satisfies Tank;
}

function toSiteAlert(r: AlertRow): SiteAlert {
  return {
    id: r.id,
    type: r.type,
    message: r.message,
    time: dateTime(r.raisedAt),
    acknowledged: r.acknowledged,
    link: r.link ?? null,
    ruleKey: r.ruleKey ?? null,
    kind: r.kind,
  } as unknown as SiteAlert;
}


const nozzleStatusConfig: Record<NozzleStatus, { color: string; label: string; pulse: boolean }> = {
  dispensing: { color: 'var(--status-active)',      label: 'Dispensing', pulse: true },
  idle:       { color: 'var(--status-idle)',        label: 'Idle',       pulse: false },
  fault:      { color: 'var(--status-fault)',       label: 'Fault',      pulse: true },
  disabled:   { color: 'var(--status-maintenance)', label: 'Disabled',   pulse: false },
};

const gradeColors: Record<string, string> = {
  PMS: 'var(--primary)',
  AGO: 'var(--warning)',
  DSL: 'var(--info)',
  ADB: 'var(--violet)',
};

const paymentBadgeConfig: Record<string, { bg: string; text: string }> = {
  Card:         { bg: 'color-mix(in srgb, var(--info) 12%, transparent)',  text: 'var(--info)' },
  Cash:         { bg: 'color-mix(in srgb, var(--muted-foreground) 12%, transparent)', text: 'var(--muted-foreground)' },
  'Mobile Money': { bg: 'color-mix(in srgb, var(--primary) 12%, transparent)', text: 'var(--primary)' },
  Fleet:        { bg: 'color-mix(in srgb, var(--violet) 12%, transparent)',  text: 'var(--violet)' },
};

const pumpStatusConfig: Record<PumpStatus, { color: string; label: string }> = {
  active:      { color: 'var(--status-active)',      label: 'Active' },
  idle:        { color: 'var(--status-idle)',        label: 'Idle' },
  fault:       { color: 'var(--status-fault)',       label: 'Fault' },
  offline:     { color: 'var(--status-offline)',     label: 'Offline' },
  maintenance: { color: 'var(--status-maintenance)', label: 'Maintenance' },
};

const tankStatusConfig: Record<TankStatus, { color: string; label: string }> = {
  normal:       { color: 'var(--status-active)', label: 'Normal' },
  low:          { color: 'var(--accent)',         label: 'Low' },
  critical:     { color: 'var(--status-fault)',   label: 'Critical' },
  replenishing: { color: 'var(--primary)',        label: 'Replenishing' },
};

function fmt(n: number) { return n.toLocaleString('en-UG'); }

export default function SiteOperationsContent() {
  const router = useRouter();
  const can = useCan();
  const { isSiteManager, assignedSite, assignedSiteId, user } = useAuth();
  const [activeTab, setActiveTab] = useState<'overview' | 'alerts'>('overview');
  const [shiftSales, setShiftSales] = useState<ShiftSalesPoint[]>([]);
  const { showToast } = useToast();

  // Determine which site data to show
  const [siteData, setSiteData] = useState<SiteData>(EMPTY_SITE);
  // The station shown: a pump card opens that station's pump.
  const [shownSite, setShownSite] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [alerts, setAlerts] = useState<SiteAlert[]>([]);
  // Head office chooses the site (a picker, or ?site= from a report's row);
  // it saw only the first trading site before.
  const askedSite = useQueryParam('site');
  const [pickedSite, setPickedSite] = useState<string | null>(null);
  useEffect(() => { if (askedSite) setPickedSite(askedSite); }, [askedSite]);
  const [siteChoices, setSiteChoices] = useState<{ id: string; name: string }[]>([]);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        // A site manager sees their own site. Head office has no site of its
        // own: the one it picked, or the first trading site.
        let siteId = isSiteManager ? assignedSiteId : null;
        if (!siteId) {
          const overview = await api.get<DashboardOverview>('/api/v1/dashboard/overview');
          if (!cancelled) setSiteChoices(overview.sites.map((x) => ({ id: x.id, name: x.name })));
          siteId = (pickedSite && overview.sites.some((x) => x.id === pickedSite) ? pickedSite : overview.sites[0]?.id) ?? null;
        }
        if (!siteId) throw new Error('There are no trading sites yet.');
        setShownSite(siteId);

        const [ops, tanks, siteAlerts, byShift] = await Promise.all([
          api.get<SiteOperations>(`/api/v1/sites/${siteId}/operations`),
          api.get<TankInventoryRow[]>('/api/v1/inventory/tanks'),
          api.get<AlertRow[]>('/api/v1/dashboard/alerts'),
          api.get<ShiftSalesPoint[]>(`/api/v1/sites/${siteId}/analytics/by-shift`),
        ]);
        if (cancelled) return;

        const mine = siteAlerts.filter((a) => a.siteId === siteId);
        setSiteData({
          siteName: ops.siteName,
          siteCode: '',
          location: ops.location,
          manager: ops.manager,
          status: mine.some((a) => a.type === 'critical')
            ? 'fault'
            : ops.shiftOpen
              ? 'active'
              : 'offline',
          pumps: toPumps(ops.nozzles),
          tanks: tanks.filter((t) => t.site === ops.siteName).map(toSiteTank),
                  alerts: mine.map(toSiteAlert),
        });
        setAlerts(mine.map(toSiteAlert));
        setShiftSales(byShift);
        setLoadError(null);
      } catch (e) {
        if (!cancelled) setLoadError((e as Error).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isSiteManager, assignedSiteId, pickedSite]);

  const pumps = siteData.pumps;
  const tanks = siteData.tanks;

  const totalRevToday = pumps.reduce((s, p) => s + p.totalRevToday, 0);
  const totalLitresToday = pumps.reduce((s, p) => s + p.totalLitresToday, 0);
  const activePumpsCount = pumps.filter((p) => p.status === 'active').length;
  const openAlertsCount = alerts.filter((a) => !a.acknowledged).length;
  // Refused, with the reason. This used to change the screen and announce
  // success without reaching the server, so the change vanished on reload.
  const acknowledgeAlert = (_id: string) => {
    router.push('/shift-operations');
  };


  const tabs: { key: typeof activeTab; label: string; badge?: number }[] = [
    { key: 'overview', label: 'Operations overview' },
    { key: 'alerts', label: 'Alerts', badge: openAlertsCount },
  ];

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="max-w-md mx-auto mt-16 text-center">
        <p className="text-sm font-semibold" style={{ color: 'var(--destructive)' }}>
          Could not load the site
        </p>
        <p className="text-sm mt-2" style={{ color: 'var(--muted-foreground)' }}>{loadError}</p>
      </div>
    );
  }

  return (
    <div className="space-y-6 fade-in">
      {/* Site header */}
      <div
        className="card p-5"
        style={{ borderColor: siteData.status === 'fault' ? 'color-mix(in srgb, var(--warning) 30%, transparent)' : siteData.status === 'active' ? 'color-mix(in srgb, var(--primary) 20%, transparent)' : 'var(--border)', backgroundColor: 'var(--card)' }}
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-4">
            <div
              className="w-12 h-12 rounded-xl flex items-center justify-center shrink-0"
              style={{ backgroundColor: 'color-mix(in srgb, var(--primary) 10%, transparent)' }}
            >
              <Icon name="BuildingStorefrontIcon" size={24} className="text-primary" />
            </div>
            <div>
              <div className="flex items-center gap-3 flex-wrap">
                <h1 className="text-xl font-semibold text-foreground">{siteData.siteName}</h1>
                {siteChoices.length > 1 && (
                  <select className="input-field text-xs" style={{ width: 'auto' }} aria-label="Site" data-site-picker=""
                          value={shownSite ?? ''} onChange={(e) => setPickedSite(e.target.value)}>
                    {siteChoices.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                  </select>
                )}
                <StatusBadge
                  status={siteData.status === 'active' ? 'active' : siteData.status === 'fault' ? 'fault' : 'offline'}
                  label={siteData.status === 'active' ? 'Trading' : siteData.status === 'fault' ? 'Needs attention' : 'No shift open'}
                />
                {siteData.siteCode && (
                  <span
                    className="text-xs px-2 py-0.5 rounded font-mono-nums"
                    style={{ backgroundColor: 'var(--muted)', color: 'var(--muted-foreground)' }}
                  >
                    {siteData.siteCode}
                  </span>
                )}
              </div>
              <p className="text-sm mt-1" style={{ color: 'var(--muted-foreground)' }}>
                {[siteData.location, siteData.manager ? `Site manager: ${siteData.manager}` : 'No site manager appointed'].filter(Boolean).join(' · ')}
              </p>
              <div className="flex items-center gap-4 mt-2 flex-wrap">
                <div className="flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--status-active)' }} />
                  <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
                    {pumps.length ? `${activePumpsCount} of ${pumps.length} pumps active` : 'No pumps (loads by meter or dip)'}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Icon name="BanknotesIcon" size={12} className="text-primary" />
                  <span className="text-xs font-mono-nums font-semibold text-foreground">
                    {cur()} {fmt(totalRevToday)}
                  </span>
                  <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>today</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Icon name="BeakerIcon" size={12} className="text-muted-foreground" />
                  <span className="text-xs font-mono-nums" style={{ color: 'var(--muted-foreground)' }}>
                    {litres(totalLitresToday, 0)} dispensed
                  </span>
                </div>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button className="btn-secondary text-sm" onClick={() => downloadCsv(`${siteData.siteName || 'site'}-sales-by-shift-${localDate()}.csv`,
                ['Shift', 'Opened', 'Closed', 'State', 'Litres', `Revenue (${cur()})`],
                shiftSales.map((x) => [shiftName(x), x.openedAt, x.closedAt ?? '', x.state, x.litres, x.revenue]))}>
              <Icon name="ArrowDownTrayIcon" size={15} />
              Export report
            </button>
            <button className="btn-primary text-sm" onClick={() => router.push('/inventory/deliveries')}>
              <Icon name="TruckIcon" size={15} />
              Book a delivery
            </button>
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1 border-b" style={{ borderColor: 'var(--border)' }}>
        {tabs.map((tab) => (
          <button
            key={`tab-${tab.key}`}
            onClick={() => setActiveTab(tab.key)}
            className={`flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-all duration-150 -mb-px ${
              activeTab === tab.key
                ? 'border-primary text-primary' :'border-transparent hover:text-foreground'
            }`}
            style={{ color: activeTab === tab.key ? 'var(--primary)' : 'var(--muted-foreground)' }}
          >
            {tab.label}
            {tab.badge !== undefined && (
              <span
                className="px-1.5 py-0.5 rounded-full text-xs font-bold"
                style={{
                  backgroundColor: activeTab === tab.key ? 'color-mix(in srgb, var(--primary) 15%, transparent)' : 'var(--muted)',
                  color: activeTab === tab.key ? 'var(--primary)' : 'var(--muted-foreground)',
                }}
              >
                {tab.badge}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Overview tab */}
      {activeTab === 'overview' && (
        <div className="space-y-6">
          {/* KPI Row */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {[
              { label: 'Sales today', value: `${cur()} ${fmt(totalRevToday)}`, icon: 'BanknotesIcon', color: 'var(--primary)' },
              { label: 'Litres dispensed', value: litres(totalLitresToday, 0), icon: 'BeakerIcon', color: 'var(--info-light)' },
              { label: 'Active pumps', value: `${activePumpsCount} / ${pumps.length}`, icon: 'BoltIcon', color: 'var(--status-maintenance)' },
              { label: 'Open alerts', value: String(openAlertsCount), icon: 'BellAlertIcon', color: openAlertsCount > 0 ? 'var(--warning)' : 'var(--primary)' },
            ].map((kpi) => (
              <div
                key={`kpi-${kpi.label}`}
                className="card p-4"
              >
                <div className="flex items-center gap-2 mb-2">
                  <div className="w-7 h-7 rounded-lg flex items-center justify-center" style={{ backgroundColor: `color-mix(in srgb, ${kpi.color} 13%, transparent)` }}>
                    <Icon name={kpi.icon as Parameters<typeof Icon>[0]['name']} size={14} style={{ color: kpi.color }} />
                  </div>
                  <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>{kpi.label}</span>
                </div>
                <p className="text-lg font-bold font-mono-nums text-foreground">{kpi.value}</p>
              </div>
            ))}
          </div>

          {/* Pumps grid */}
          <div>
            <h2 className="text-sm font-semibold text-foreground mb-3">Pumps</h2>
            {pumps.length === 0 && (
              <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
                This site has no pumps set up. A depot loads trucks by meter or dip; its loads are on the Depot screen.
              </p>
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {pumps.map((pump) => {
                const cfg = pumpStatusConfig[pump.status] ?? pumpStatusConfig.idle;   // an unknown status must not take the screen down
                return (
                  <div
                    key={pump.id}
                    className="card p-4 space-y-3"
                    {...rowOpen(() => router.push(`/pump-history?pump=${encodeURIComponent(pump.id)}${shownSite ? `&site=${shownSite}` : ''}`), `Pump ${pump.id}: who held its nozzles, shift by shift`)}
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <div
                          className="w-8 h-8 rounded-lg flex items-center justify-center"
                          style={{ backgroundColor: `color-mix(in srgb, ${cfg.color} 8%, transparent)` }}
                        >
                          <Icon name="BoltIcon" size={16} style={{ color: cfg.color }} />
                        </div>
                        <div>
                          <p className="text-sm font-semibold text-foreground">Pump {pump.number}</p>
                          <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>{pump.lastActive}</p>
                        </div>
                      </div>
                      <span
                        className="text-xs px-2 py-1 rounded-full font-medium"
                        style={{ backgroundColor: `color-mix(in srgb, ${cfg.color} 8%, transparent)`, color: cfg.color }}
                      >
                        {cfg.label}
                      </span>
                    </div>
                    <div className="space-y-2">
                      {pump.nozzles.map((nozzle) => {
                        const nCfg = nozzleStatusConfig[nozzle.status] ?? nozzleStatusConfig.idle;
                        return (
                          <div
                            key={nozzle.id}
                            className="flex items-center justify-between px-3 py-2 rounded-lg"
                            style={{ backgroundColor: 'rgb(var(--overlay-rgb) / 0.03)', border: '1px solid rgb(var(--overlay-rgb) / 0.05)' }}
                          >
                            <div className="flex items-center gap-2">
                              <div
                                className={`w-1.5 h-1.5 rounded-full ${nCfg.pulse ? 'pulse-dot' : ''}`}
                                style={{ backgroundColor: nCfg.color }}
                              />
                              <span className="text-xs font-medium text-foreground">{nozzle.code} · {nozzle.grade}</span>
                              {nozzle.attendantName && <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>{nozzle.attendantName}</span>}
                            </div>
                            <div className="flex items-center gap-3">
                              <span className="text-xs font-mono-nums" style={{ color: 'var(--muted-foreground)' }}>
                                {fmt(nozzle.litresDispensedToday)} L
                              </span>
                              <span className="text-xs" style={{ color: nCfg.color }}>{nCfg.label}</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    <div className="flex items-center justify-between pt-1 border-t" style={{ borderColor: 'rgb(var(--overlay-rgb) / 0.05)' }}>
                      <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>Today</span>
                      <span className="text-xs font-mono-nums font-semibold text-foreground">
                        {cur()} {fmt(pump.totalRevToday)} · {fmt(pump.totalLitresToday)} L
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Tanks */}
          <div>
            <h2 className="text-sm font-semibold text-foreground mb-3">Tanks</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {tanks.map((tank) => {
                const tCfg = tankStatusConfig[tank.status] ?? tankStatusConfig.normal;
                return (
                  <div
                    key={tank.id}
                    className="card p-4 space-y-3"
                    {...rowOpen(() => router.push(`/inventory/tanks?tank=${tank.id}`), `Open the ${tank.grade} tank: its dips and deliveries`)}
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Icon name="BeakerIcon" size={16} style={{ color: gradeColors[tank.gradeCode] ?? 'var(--primary)' }} />
                        <span className="text-sm font-semibold text-foreground">{tank.grade}</span>
                      </div>
                      <span
                        className="text-xs px-2 py-1 rounded-full"
                        style={{ backgroundColor: `color-mix(in srgb, ${tCfg.color} 8%, transparent)`, color: tCfg.color }}
                      >
                        {tCfg.label}
                      </span>
                    </div>
                    <TankFillBar fillPct={tank.fillPct} status={tank.status} />
                    <div className="grid grid-cols-3 gap-2 text-xs">
                      <div>
                        <p style={{ color: 'var(--muted-foreground)' }}>Current</p>
                        <p className="font-mono-nums font-semibold text-foreground">{fmt(tank.currentLitres)} L</p>
                      </div>
                      <div>
                        <p style={{ color: 'var(--muted-foreground)' }}>Capacity</p>
                        <p className="font-mono-nums font-semibold text-foreground">{fmt(tank.capacityLitres)} L</p>
                      </div>
                      <div>
                        <p style={{ color: 'var(--muted-foreground)' }}>Hrs to empty</p>
                        <p className="font-mono-nums font-semibold" style={{ color: tank.status === 'critical' ? 'var(--status-fault)' : 'var(--foreground)' }}>
                          {tank.hoursToEmpty == null ? '—' : `${tank.hoursToEmpty.toFixed(1)}h`}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center justify-between text-xs pt-1 border-t" style={{ borderColor: 'rgb(var(--overlay-rgb) / 0.05)' }}>
                      <span style={{ color: 'var(--muted-foreground)' }}>Last delivery: {tank.lastDelivery}</span>
                      <span style={{ color: tank.nextDelivery === 'Today' ? 'var(--primary)' : 'var(--muted-foreground)' }}>
                        Next: {tank.nextDelivery ?? 'Not scheduled'}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Sales by shift */}
          <div className="card p-4">
            <h2 className="text-sm font-semibold text-foreground mb-1">Sales by shift, this business day</h2>
            <p className="text-xs mb-4" style={{ color: 'var(--muted-foreground)' }}>
              Measured from the meters when each shift closes. Sales are not recorded hour by hour, so no hourly figure is shown. Tap a bar to open that shift.
            </p>
            <ShiftSalesChart rows={shiftSales} />
          </div>
        </div>
      )}

      {/* Transactions tab */}
      {activeTab === 'alerts' && (
        <div className="space-y-3">
          {alerts.length === 0 && (
            <div className="card p-8 text-center">
              <Icon name="CheckCircleIcon" size={32} className="text-primary mx-auto mb-2" />
              <p className="text-sm text-foreground font-medium">No active alerts</p>
              <p className="text-xs mt-1" style={{ color: 'var(--muted-foreground)' }}>All systems operating normally</p>
            </div>
          )}
          {alerts.map((alert) => {
            const alertColors: Record<string, { bg: string; border: string; dot: string }> = {
              critical: { bg: 'color-mix(in srgb, var(--danger) 8%, transparent)', border: 'color-mix(in srgb, var(--danger) 30%, transparent)', dot: 'var(--danger)' },
              fault:    { bg: 'color-mix(in srgb, var(--warning) 8%, transparent)', border: 'color-mix(in srgb, var(--warning) 30%, transparent)', dot: 'var(--warning)' },
              warning:  { bg: 'color-mix(in srgb, var(--caution) 6%, transparent)',  border: 'color-mix(in srgb, var(--caution) 25%, transparent)',  dot: 'var(--caution)' },
              info:     { bg: 'color-mix(in srgb, var(--info) 6%, transparent)', border: 'color-mix(in srgb, var(--info) 20%, transparent)', dot: 'var(--info)' },
            };
            const ac = alertColors[alert.type];
            return (
              <div
                key={alert.id}
                className="card p-4 flex items-start gap-3"
                style={{ backgroundColor: ac.bg, borderColor: ac.border, opacity: alert.acknowledged ? 0.6 : 1 }}
                {...(alert.link ? rowOpen(() => router.push(alert.link!), `${alert.message}: open its cause`) : {})}
              >
                <div className="w-2 h-2 rounded-full mt-1.5 shrink-0" style={{ backgroundColor: ac.dot }} />
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-foreground">{alert.message}</p>
                  <div className="flex items-center gap-3 mt-1">
                    <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>{alert.time}</span>
                    {alert.source && <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>· {alert.source}</span>}
                    {alert.acknowledged && <span className="text-xs text-primary">· Acknowledged</span>}
                    {alert.ruleKey && can('report.view') && (
                      <Link href={ruleHref(alert.ruleKey)} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}
                            className="text-xs underline" style={{ color: 'var(--muted-foreground)' }} data-alert-rule={alert.ruleKey}>
                        The rule
                      </Link>
                    )}
                  </div>
                </div>
                {!alert.acknowledged && alert.kind !== 'stock' && (
                  <button
                    onClick={() => acknowledgeAlert(alert.id)}
                      title="Resolve it in Shift Operations, with what was found"
                    className="text-xs px-3 py-1.5 rounded-lg shrink-0 transition-all hover:opacity-80"
                    style={{ backgroundColor: 'rgb(var(--overlay-rgb) / 0.06)', color: 'var(--muted-foreground)', border: '1px solid rgb(var(--overlay-rgb) / 0.08)' }}
                  >Resolve</button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}