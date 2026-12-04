'use client';
import React, { useEffect, useState } from 'react';
import Icon from '@/components/ui/AppIcon';
import { currentTheme, setTheme, type Theme } from '@/lib/theme';

/** One button: shows what it will switch to, and says so to a screen reader. */
export default function ThemeToggle({ className = '' }: { className?: string }) {
  const [theme, setLocal] = useState<Theme>('light');
  useEffect(() => { setLocal(currentTheme()); }, []);
  const next: Theme = theme === 'dark' ? 'light' : 'dark';
  const label = next === 'dark' ? 'Switch to dark mode' : 'Switch to light mode';
  return (
    <button
      type="button"
      onClick={() => { setTheme(next); setLocal(next); }}
      aria-label={label}
      title={label}
      data-theme-toggle={theme}
      className={`w-9 h-9 flex items-center justify-center rounded-xl transition-colors duration-150 hover:bg-overlay/[0.06] ${className}`}
      style={{ color: 'var(--muted-foreground)' }}
    >
      <Icon name={next === 'dark' ? 'MoonIcon' : 'SunIcon'} size={18} />
    </button>
  );
}
