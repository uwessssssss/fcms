'use client';
import React, { useEffect, useRef } from 'react';

/**
 * What a row opens: the record in full, readable, with what to do next.
 * A panel at the side on a wide screen, a sheet from the bottom on a phone.
 * Esc, the close button or a tap outside closes it; focus moves into it so a
 * keyboard user lands on it.
 *
 * fields: label and value pairs, shown in the order given. A null or empty
 * value is shown as a dash, never left out: an empty field is information.
 * wide: for a record with tables in it (a shift's meters and tanks), which
 * do not fit the usual 420 px.
 */
export default function DetailDrawer({
  title, subtitle, fields, children, onClose, wide = false,
}: {
  title: string;
  subtitle?: string;
  fields: [string, React.ReactNode][];
  children?: React.ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  const closeRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-stretch sm:justify-end"
         style={{ background: 'rgba(0,0,0,0.45)' }} onClick={onClose} data-drawer="">
      <div role="dialog" aria-modal="true" aria-label={title}
           className={`w-full ${wide ? 'sm:w-[min(760px,92vw)]' : 'sm:w-[420px]'} max-h-[85vh] sm:max-h-none overflow-y-auto rounded-t-2xl sm:rounded-none border-t sm:border-t-0 sm:border-l p-5 space-y-4`}
           style={{ background: 'var(--card)', borderColor: 'var(--border)' }}
           onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-foreground break-words">{title}</h2>
            {subtitle && <p className="text-xs mt-0.5" style={{ color: 'var(--muted-foreground)' }}>{subtitle}</p>}
          </div>
          <button ref={closeRef} onClick={onClose} aria-label="Close" title="Close"
                  className="shrink-0 px-3 py-1.5 rounded-lg text-sm"
                  style={{ background: 'var(--muted)', color: 'var(--foreground)' }}>
            Close
          </button>
        </div>
        <dl className="divide-y" style={{ borderColor: 'var(--border)' }}>
          {fields.map(([label, value]) => (
            <div key={label} className="flex items-baseline justify-between gap-4 py-2 text-sm">
              <dt style={{ color: 'var(--muted-foreground)' }}>{label}</dt>
              <dd className="text-right text-foreground font-mono-nums break-words">
                {value === null || value === undefined || value === '' ? '—' : value}
              </dd>
            </div>
          ))}
        </dl>
        {children}
      </div>
    </div>
  );
}
