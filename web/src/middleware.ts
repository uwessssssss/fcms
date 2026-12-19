import { NextResponse, type NextRequest } from 'next/server';

/**
 * A content security policy with a fresh nonce on every page.
 *
 * Only scripts carrying this request's nonce run -- Next stamps it on its own
 * -- and what they load ('strict-dynamic'). A script injected into a page by a
 * bug has no nonce and does not run. Inline styles stay allowed: the screens
 * use them throughout, and a style cannot read a page or send a request.
 * Connections go to this site and the API only; nothing is framed.
 */
export function middleware(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const dev = process.env.NODE_ENV !== 'production';
  // The same default lib/api.ts calls when NEXT_PUBLIC_API_URL is unset. Without
  // it a fresh clone's policy allowed only the page's own origin, and the
  // browser blocked every call to the API -- sign-in failed with a bare network
  // error.
  const api = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:5000').replace(/\/$/, '');
  let apiOrigin = '';
  try { apiOrigin = api ? new URL(api).origin : ''; } catch { apiOrigin = ''; }

  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    `connect-src 'self'${apiOrigin ? ` ${apiOrigin}` : ''}${dev ? ' ws: wss:' : ''}`,
    // The offline shell (public/sw.js), from this site only.
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');

  // Next reads the nonce from the request's policy and puts it on its scripts.
  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set('Content-Security-Policy', csp);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set('Content-Security-Policy', csp);
  return res;
}

export const config = {
  // Pages only: not Next's static files, images or the icon.
  matcher: [{
    source: '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|svg|ico|webp)$).*)',
    missing: [{ type: 'header', key: 'next-router-prefetch' }, { type: 'header', key: 'purpose', value: 'prefetch' }],
  }],
};
