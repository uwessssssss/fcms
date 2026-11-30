'use client';
import React, { useEffect, useRef, useState } from 'react';
import { GLOSSARY, type GlossaryKey } from '@/lib/glossary';

/**
 * A word the reader may not know, explained in one sentence on tap.
 *
 * A tap rather than a hover: most managers read this on a phone, and a hover
 * never happens there. The word keeps its place in the sentence; a dotted
 * underline says it can be asked about. Esc or a tap elsewhere closes it.
 */
export default function Term({ k, children }: { k: GlossaryKey; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  // Where to draw it: fixed to the window and kept inside it, so a table that
  // scrolls in its own box cannot clip it and a phone's edge cannot cut it.
  const [at, setAt] = useState<{ left: number; top: number; width: number } | null>(null);
  const ref = useRef<HTMLSpanElement | null>(null);
  const place = () => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const width = Math.min(256, window.innerWidth - 16);
    setAt({ left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)), top: r.bottom + 4, width });
  };
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    const onDown = (e: Event) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const onMove = () => setOpen(false);
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onMove);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('scroll', onMove, true);
      window.removeEventListener('resize', onMove);
    };
  }, [open]);
  return (
    <span ref={ref} className="relative inline" data-term={k}>
      <button type="button" onClick={(e) => { e.stopPropagation(); place(); setOpen((o) => !o); }} aria-expanded={open}
              className="inline p-0 m-0 bg-transparent border-0 font-inherit text-inherit"
              style={{ textDecoration: 'underline dotted', textUnderlineOffset: '3px', cursor: 'help', font: 'inherit', color: 'inherit' }}>
        {children}
      </button>
      {open && at && (
        <span role="tooltip" data-term-open=""
              className="fixed z-50 block p-3 rounded-lg border text-xs font-normal normal-case tracking-normal text-left whitespace-normal"
              style={{ left: at.left, top: at.top, width: at.width, background: 'var(--card)', borderColor: 'var(--border)', color: 'var(--foreground)', boxShadow: '0 6px 20px rgba(0,0,0,0.25)' }}>
          {GLOSSARY[k]}
        </span>
      )}
    </span>
  );
}
