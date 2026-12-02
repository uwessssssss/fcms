'use client';
import React, { useMemo, useState } from 'react';

type Value = string | number | null | undefined;

/**
 * A table that sorts by its columns. Give the rows and, for each header that
 * should sort, how to read its value:
 *
 *   const sort = useSort(filtered, { Date: (e) => e.date, Amount: (e) => e.amount });
 *   <thead>{headers.map((h) => sort.th(h, 'px-4 py-3 text-left text-xs font-semibold', style))}</thead>
 *   <tbody>{sort.sorted.map(...)}</tbody>
 *
 * A first click sorts a figure largest first and words A to Z; a second click
 * turns it round. Numbers compare as numbers, words naturally ("Pump 2" before
 * "Pump 10"), and blanks always last. A header with no reader is not sortable.
 */
export function useSort<T>(rows: T[], by: Record<string, (r: T) => Value>) {
  const [key, setKey] = useState<string | null>(null);
  const [dir, setDir] = useState<'asc' | 'desc'>('asc');

  const sorted = useMemo(() => {
    const read = key ? by[key] : undefined;
    if (!read) return rows;
    const sign = dir === 'asc' ? 1 : -1;
    // One rule for every pair, or the order is not an order: a number beside
    // numeric text, or a NaN, compared by different rules mid-sort and left
    // rows stuck where they were. Numeric text is a number; NaN is a blank.
    const norm = (v: Value): number | string | null => {
      if (v === null || v === undefined || v === '') return null;
      if (typeof v === 'number') return Number.isNaN(v) ? null : v;
      const t = String(v).trim();
      return t !== '' && /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : t;
    };
    return [...rows].sort((a, b) => {
      const x = norm(read(a)), y = norm(read(b));
      if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;   // blanks last, either way
      if (typeof x === 'number' && typeof y === 'number') return (x - y) * sign;
      if (typeof x === 'number') return -1 * sign;                               // figures before words
      if (typeof y === 'number') return 1 * sign;
      return x.localeCompare(y, undefined, { numeric: true, sensitivity: 'base' }) * sign;
    });
    // `by` is rebuilt each render; the readers only change with the rows.
  }, [rows, key, dir]);   // eslint-disable-line react-hooks/exhaustive-deps

  const choose = (label: string) => {
    if (key === label) { setDir((d) => (d === 'asc' ? 'desc' : 'asc')); return; }
    const sample = rows.map((r) => by[label]?.(r)).find((v) => v !== null && v !== undefined && v !== '');
    setKey(label);
    setDir(typeof sample === 'number' ? 'desc' : 'asc');
  };

  function th(label: string, className?: string, style?: React.CSSProperties) {
    if (!by[label]) return <th key={label} className={className} style={style}>{label}</th>;
    const on = key === label;
    return (
      <th key={label} className={className} style={style}
          aria-sort={on ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
        <button type="button" onClick={() => choose(label)} data-sort={label}
                /* min-h-6: 24 px, the smallest a finger hits reliably (WCAG 2.2 AA). */
                className="inline-flex items-center gap-1 min-h-6 font-semibold hover:text-foreground"
                title={`Sort by ${label.toLowerCase()}`}>
          {label}
          <span aria-hidden="true" style={{ opacity: on ? 1 : 0.35 }}>
            {on ? (dir === 'asc' ? '▲' : '▼') : '⇅'}
          </span>
        </button>
      </th>
    );
  }

  return { sorted, th, key, dir };
}
