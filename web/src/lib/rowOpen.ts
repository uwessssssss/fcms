import type React from 'react';

/** Just what the handlers read, so any event type will do. */
type Ev = { target: EventTarget | null; currentTarget: EventTarget | null };

/**
 * Props that make a table row open something: click or tap anywhere on it,
 * or Enter / Space when it has focus. A click on a control inside the row (a
 * button, link or input) does what that control does instead.
 *
 *   <tr {...rowOpen(() => setDetailFor(r.id), 'Open this shift')}>
 */
export function rowOpen(open: () => void, label: string) {
  return {
    onClick: (e: Ev) => {
      if ((e.target as HTMLElement | null)?.closest('button, a, input, select, textarea, label')) return;
      open();
    },
    onKeyDown: (e: Ev & { key: string; preventDefault: () => void }) => {
      if (e.target !== e.currentTarget) return;
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); }
    },
    tabIndex: 0,
    title: label,
    'aria-label': label,
    'data-opens': '',
    style: { cursor: 'pointer' } as React.CSSProperties,
  };
}
