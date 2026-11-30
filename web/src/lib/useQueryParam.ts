'use client';
import { useEffect, useState } from 'react';

/**
 * A value from the address bar, read once when the screen opens: how a link
 * says what to open ("/shift-closure/reports?shift=..." opens that shift).
 * Read in an effect, not during render, so the server-rendered page and the
 * browser agree.
 */
export function useQueryParam(name: string): string | null {
  const [value, setValue] = useState<string | null>(null);
  useEffect(() => {
    try { setValue(new URLSearchParams(window.location.search).get(name)); } catch { /* no window */ }
  }, [name]);
  return value;
}
