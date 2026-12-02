'use client';
import React, { useEffect, useState } from 'react';

/**
 * A long list shown fifty rows at a time, with "Show more" under it. Totals
 * and counts should keep using the full list; only what is drawn is paged.
 * A month of mobile-money lines, meter divergences or journals ran past
 * 10,000 px on a phone.
 */
export function usePaged<T>(rows: T[], page = 50): { visible: T[]; more: React.ReactNode } {
  const [shown, setShown] = useState(page);
  useEffect(() => { setShown(page); }, [rows.length, page]);   // a new filter starts again
  const visible = rows.slice(0, shown);
  const left = rows.length - visible.length;
  const more = left > 0 ? (
    <div className="flex items-center justify-between gap-3 px-4 py-3 text-xs"
         style={{ borderTop: '1px solid var(--border)', color: 'var(--muted-foreground)' }}>
      <span>Showing {visible.length} of {rows.length}</span>
      <button onClick={() => setShown((n) => n + page)} className="px-3 py-1.5 rounded-lg font-semibold"
              style={{ background: 'color-mix(in srgb, var(--primary) 12%, transparent)', color: 'var(--primary)' }}>
        Show {Math.min(page, left)} more
      </button>
    </div>
  ) : null;
  return { visible, more };
}
