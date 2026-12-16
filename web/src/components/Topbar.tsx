'use client';
import React, { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';

import Icon from '@/components/ui/AppIcon';
import ThemeToggle from '@/components/ThemeToggle';
import { useVisibleNav } from '@/components/Sidebar';
import { useAuth } from '@/context/AuthContext';
import { isCompanyWide } from '@/lib/roles';
import { useSiteOptions } from '@/lib/useSites';
import { getWorkingSite, setWorkingSite } from '@/lib/workingSite';
import { businessToday, siteClock } from '@/lib/dates';
import { useOpenAlerts } from '@/lib/useOpenAlerts';

/**
 * The bar across the top. Every control in it does what it shows:
 *   - search goes to a screen (Ctrl/Cmd+K) -- it was a box that ignored typing;
 *   - the clock is the time now -- it said 16:57 forever;
 *   - the bell's dot is lit only when alerts are open, and opens them -- it
 *     did nothing and was always lit;
 *   - the sun or moon switches between light and dark for this device;
 *   - the site and the business date are labels -- they wore dropdown arrows
 *     for menus that did not exist, and the date was fixed at 16/09/2026.
 */
export default function Topbar({ onMenu }: { onMenu?: () => void } = {}) {
  const router = useRouter();
  const { isSiteManager, assignedSite, user } = useAuth();
  const companyWide = isCompanyWide(user?.role);
  const siteOptions = useSiteOptions();
  // The server's default when none is chosen: the first station by name.
  const defaultSite = useMemo(() => {
    const byName = [...siteOptions].sort((a, b) => a.name.localeCompare(b.name));
    return (byName.find((x) => x.kind === 'STATION') ?? byName[0])?.id ?? '';
  }, [siteOptions]);
  const workingSite = getWorkingSite() ?? defaultSite;
  const visible = useVisibleNav();
  const openAlerts = useOpenAlerts();
  const [searchOpen, setSearchOpen] = useState(false);
  const [q, setQ] = useState('');
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setSearchOpen(true); }
      if (e.key === 'Escape') { setSearchOpen(false); setQ(''); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const matches = useMemo(() => {
    const t = q.trim().toLowerCase();
    const seen = new Set<string>();
    return visible
      .filter((n) => n.href !== '#' && (!t || n.label.toLowerCase().includes(t) || n.group.toLowerCase().includes(t)))
      .filter((n) => (seen.has(n.href + n.label) ? false : (seen.add(n.href + n.label), true)))
      .slice(0, 8);
  }, [q, visible]);

  const go = (href: string) => { setSearchOpen(false); setQ(''); router.push(href); };
  // The site's time, as its business day is: not the device's (dates.ts).
  const time = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZone: siteClock().timeZone ?? undefined });
  const bday = businessToday();
  const bdayLabel = `${bday.slice(8, 10)}/${bday.slice(5, 7)}/${bday.slice(0, 4)}`;

  return (
    <header
      className="flex items-center gap-3 px-4 sm:px-6 lg:px-8 shrink-0"
      style={{
        height: 64,
        background: 'color-mix(in srgb, var(--background) 90%, transparent)',
        backdropFilter: 'blur(12px)',
        WebkitBackdropFilter: 'blur(12px)',
        borderBottom: '1px solid rgb(var(--overlay-rgb) / 0.05)',
        boxShadow: '0 1px 0 var(--border)',
      }}
    >
      {/* The menu, below laptop width (the sidebar is a drawer there). */}
      <button
        type="button"
        onClick={onMenu}
        aria-label="Open the menu"
        className="lg:hidden -ml-1 p-2 rounded-lg hover:bg-overlay/[0.06]"
        style={{ color: 'var(--foreground)' }}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M4 6h16M4 12h16M4 18h16" />
        </svg>
      </button>
      {/* Go to a screen */}
      <div className="flex-1 max-w-sm relative">
        {searchOpen ? (
          <div className="relative">
            <Icon name="MagnifyingGlassIcon" size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input
              autoFocus
              className="input-field pl-10 py-2 text-sm"
              placeholder="Go to a screen…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && matches[0]) go(matches[0].href); }}
              onBlur={() => setTimeout(() => setSearchOpen(false), 150)}
            />
            {matches.length > 0 && (
              <div className="absolute left-0 right-0 mt-1 rounded-xl border overflow-hidden z-50"
                   style={{ background: 'var(--card)', borderColor: 'var(--border)' }}>
                {matches.map((n) => (
                  <button key={n.key} onMouseDown={(e) => e.preventDefault()} onClick={() => go(n.href)}
                          className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-overlay/[0.04]">
                    <Icon name={n.icon} size={14} className="text-muted-foreground" />
                    <span className="text-foreground">{n.label}</span>
                    <span className="ml-auto text-xs" style={{ color: 'var(--muted-foreground)' }}>{n.group}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <button
            onClick={() => setSearchOpen(true)}
            className="flex items-center gap-2.5 px-3.5 py-2 rounded-xl text-sm transition-all duration-150 hover:bg-overlay/[0.04]"
            style={{ color: 'var(--muted-foreground)' }}
          >
            <Icon name="MagnifyingGlassIcon" size={15} />
            <span className="text-sm whitespace-nowrap">Go to a screen…</span>
            <span className="hidden sm:inline ml-2 px-1.5 py-0.5 rounded-md text-xs font-mono whitespace-nowrap"
                  style={{ background: 'rgb(var(--overlay-rgb) / 0.06)', border: '1px solid rgb(var(--overlay-rgb) / 0.08)', color: 'var(--muted-foreground)' }}>
              Ctrl K
            </span>
          </button>
        )}
      </div>

      {/* The time now */}
      <div className="hidden md:flex items-center gap-2 px-3 py-1.5 rounded-xl"
           style={{ background: 'color-mix(in srgb, var(--primary) 6%, transparent)', border: '1px solid color-mix(in srgb, var(--primary) 15%, transparent)' }}>
        <span className="w-2 h-2 rounded-full" style={{ backgroundColor: 'var(--primary)' }} />
        <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>{time}</span>
      </div>

      {/* Light or dark, for this device */}
      <ThemeToggle />

      {/* Open alerts */}
      <button
        onClick={() => router.push('/#alerts')}
        title={openAlerts ? `${openAlerts} open alert(s)` : 'No open alerts'}
        className="relative w-9 h-9 flex items-center justify-center rounded-xl transition-all duration-150 hover:bg-overlay/[0.04]"
        style={{ color: 'var(--muted-foreground)' }}
      >
        <Icon name="BellIcon" size={18} />
        {(openAlerts ?? 0) > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-4 h-4 px-1 rounded-full text-[10px] font-bold flex items-center justify-center"
                style={{ backgroundColor: 'var(--status-fault)', color: '#000' }}>
            {(openAlerts ?? 0) > 99 ? '99+' : openAlerts}
          </span>
        )}
      </button>

      {/* Whose sites. Station staff: their own. Head office: the working site
          its station screens act on (lib/workingSite) -- this was a label
          reading "All Sites" that chose nothing, so those screens read the
          head office's own site, which holds nothing. */}
      {companyWide && siteOptions.length > 0 ? (
        <label className="hidden lg:flex items-center gap-2 px-3 py-1.5 rounded-xl"
               title="The station or depot that pump, stock, loss and price screens show"
               style={{ background: 'rgb(var(--overlay-rgb) / 0.03)', border: '1px solid rgb(var(--overlay-rgb) / 0.07)' }}>
          <Icon name="MapPinIcon" size={13} style={{ color: 'var(--primary)' }} />
          <select aria-label="Working site" className="bg-transparent text-sm font-medium text-foreground outline-none"
                  value={workingSite}
                  onChange={(e) => { setWorkingSite(e.target.value); window.location.reload(); }}>
            {siteOptions.map((x) => (
              <option key={x.id} value={x.id} style={{ background: 'var(--card)' }}>{x.name}{x.kind === 'DEPOT' ? ' (depot)' : ''}</option>
            ))}
          </select>
        </label>
      ) : (
        <div className="hidden lg:flex items-center gap-2 px-3.5 py-2 rounded-xl"
             style={{
               background: isSiteManager ? 'color-mix(in srgb, var(--info-light) 6%, transparent)' : 'rgb(var(--overlay-rgb) / 0.03)',
               border: isSiteManager ? '1px solid color-mix(in srgb, var(--info-light) 15%, transparent)' : '1px solid rgb(var(--overlay-rgb) / 0.07)',
             }}>
          <Icon name="MapPinIcon" size={13} style={{ color: isSiteManager ? 'var(--info-light)' : 'var(--primary)' }} />
          <span className="text-sm font-medium" style={{ color: isSiteManager ? 'var(--info-light)' : 'var(--foreground)' }}>
            {isSiteManager && assignedSite ? assignedSite : 'All sites'}
          </span>
        </div>
      )}

      {/* The business day: 06:00 to 06:00, so 02:00 belongs to yesterday */}
      <div className="hidden xl:flex items-center gap-2 px-3.5 py-2 rounded-xl"
           title="The business day runs from 06:00 to 06:00"
           style={{ background: 'rgb(var(--overlay-rgb) / 0.03)', border: '1px solid rgb(var(--overlay-rgb) / 0.07)' }}>
        <Icon name="CalendarDaysIcon" size={13} className="text-muted-foreground" />
        <span className="text-sm" style={{ color: 'var(--muted-foreground)' }}>Business day {bdayLabel}</span>
      </div>
    </header>
  );
}
