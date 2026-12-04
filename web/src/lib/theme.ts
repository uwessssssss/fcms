/**
 * Light or dark. Light is the default: a forecourt screen is read in daylight.
 * The choice lives in a cookie so the server can put it on <html> before the
 * first paint (app/layout.tsx) -- no flash of the wrong theme, and no inline
 * script for the content security policy to allow. It belongs to the device,
 * not the person: a shared till keeps its setting whoever signs in.
 */
export type Theme = 'light' | 'dark';
export const THEME_COOKIE = 'fcms_theme';

export function themeFromCookie(value: string | undefined): Theme {
  return value === 'dark' ? 'dark' : 'light';
}

export function currentTheme(): Theme {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

export function setTheme(theme: Theme): void {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${THEME_COOKIE}=${theme}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
}
