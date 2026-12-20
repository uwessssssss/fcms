'use client';
import { useEffect } from 'react';

/**
 * Escape closes the pop-up it sits in, as the shared Modal and DetailDrawer
 * already do. Eleven screens drew their own pop-ups without it, so a form
 * opened by mistake could only be left with the mouse (click-through before
 * the director demo, 20 Dec 2026). Render it inside the pop-up.
 */
export default function EscapeCloses({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return null;
}
