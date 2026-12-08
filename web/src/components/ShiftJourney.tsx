'use client';
import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import Icon from '@/components/ui/AppIcon';
import { api } from '@/lib/api';
import { shiftLabelName } from '@/lib/shiftLabel';
import type { ShiftSummary } from '@/types/api';
import { timeOnly } from '@/lib/format';

/**
 * The three shift screens as one journey: run the shift, close it, look back.
 * They were three entries in the sidebar with nothing saying how they relate,
 * so a supervisor had to know that dips during the shift live on one screen
 * and the closing dip on another. This bar sits at the top of each, says
 * which shift is open, and where this screen falls.
 */
export type JourneyStep = 'during' | 'close' | 'past';

export default function ShiftJourney({ at }: { at: JourneyStep }) {
  // undefined while asking; null when nothing is open.
  const [open, setOpen] = useState<ShiftSummary | null | undefined>(undefined);
  useEffect(() => {
    let gone = false;
    api.get<ShiftSummary | undefined>('/api/shifts/current')
      .then((s) => { if (!gone) setOpen(s ?? null); })
      .catch(() => { if (!gone) setOpen(null); });
    return () => { gone = true; };
  }, []);

  const since = open ? timeOnly(open.openedAt) : '';
  const steps: { key: JourneyStep; n?: number; label: string; href: string; note: string }[] = [
    { key: 'during', n: 1, label: 'During the shift', href: '/shift-operations',
      note: open ? 'dips, drops, tests, handovers' : 'open a shift here' },
    { key: 'close', n: 2, label: 'Close the shift', href: '/shift-closure',
      note: open ? 'meters, dips, cash, close' : 'nothing open to close' },
    { key: 'past', label: 'Past shifts', href: '/shift-closure/reports', note: 'reports and statements' },
  ];

  return (
    <nav aria-label="Shifts" data-shift-journey={at} className="no-print rounded-xl border p-2 flex flex-col xl:flex-row xl:items-center gap-2"
         style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
      <div className="flex items-center gap-2 px-2 py-1 xl:w-56 shrink-0">
        <span className="w-2 h-2 rounded-full shrink-0" aria-hidden="true"
              style={{ backgroundColor: open ? 'var(--success)' : 'var(--muted-foreground)' }} />
        <span className="text-sm font-semibold text-foreground truncate" data-shift-open={open ? open.id : ''}>
          {open === undefined ? 'Checking...' : open
            ? `${shiftLabelName(open.label)} shift, open since ${since}`
            : 'No shift is open'}
        </span>
      </div>
      {/* Three equal columns at every width, and words that wrap rather
          than cut: at 390 px a scrolling row hid "Past shifts" off the edge,
          and on the narrower desktop closure screen a row clipped its notes
          and pushed the page 14 px sideways. */}
      <ol className="grid grid-cols-3 gap-1 md:gap-2 flex-1 min-w-0">
        {steps.map((st, i) => {
          const here = st.key === at;
          return (
            <li key={st.key} className="flex items-center gap-1 min-w-0">
              <Link href={st.href} aria-current={here ? 'page' : undefined}
                className="flex-1 min-w-0 flex flex-col md:flex-row items-center gap-1 md:gap-2.5 rounded-lg px-1 md:px-3 py-2 text-center md:text-left transition-colors hover:bg-overlay/[0.04]"
                style={{ backgroundColor: here ? 'color-mix(in srgb, var(--primary) 10%, transparent)' : 'transparent' }}>
                <span className="w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold shrink-0"
                      style={{ backgroundColor: here ? 'var(--primary)' : 'var(--muted)', color: here ? 'var(--primary-foreground)' : 'var(--muted-foreground)' }}>
                  {st.n ?? <Icon name="ClockIcon" size={13} />}
                </span>
                <span className="min-w-0 w-full">
                  <span className="block text-xs md:text-sm font-semibold leading-tight" style={{ color: here ? 'var(--primary)' : 'var(--foreground)' }}>{st.label}</span>
                  <span className="hidden md:block text-xs leading-tight" style={{ color: 'var(--muted-foreground)' }}>{st.note}</span>
                </span>
              </Link>
              {i < steps.length - 1 && (
                <Icon name="ChevronRightIcon" size={14} className="hidden lg:block shrink-0" style={{ color: 'var(--muted-foreground)' } as React.CSSProperties} />
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
