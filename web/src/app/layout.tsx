import React from 'react';
import type { Metadata, Viewport } from 'next';
import { GeistSans } from 'geist/font/sans';
import { GeistMono } from 'geist/font/mono';
import '../styles/tailwind.css';
import { AuthProvider } from '@/context/AuthContext';
import { ToastProvider } from '@/components/ui/Toast';
import { cookies, headers } from 'next/headers';
import { THEME_COOKIE, themeFromCookie } from '@/lib/theme';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
};

export const metadata: Metadata = {
  title: 'Forecourt — Multi-Site Fuel Station Operations',
  description:
    'Forecourt gives head office teams a real-time consolidated view of pump status, tank stock levels, and revenue across all fuel station locations.',
  icons: {
    icon: [{ url: '/favicon.ico', type: 'image/x-icon' }],
  },
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // Reading the request makes every page render per request, so each carries
  // the nonce of its own content security policy (src/middleware.ts). A page
  // built ahead of time would carry none, and its scripts would be refused.
  await headers();
  // Light unless this device chose dark (lib/theme.ts). Set here, on the
  // server, so the first paint is already the right theme.
  const theme = themeFromCookie((await cookies()).get(THEME_COOKIE)?.value);
  return (
    <html lang="en" data-theme={theme} style={{ colorScheme: theme }}
          className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body className={GeistSans.className}>
        <AuthProvider>
          {/* One place for every screen's messages. It used to be mounted by
              four pages only: on the other twenty-four every "saved" and
              every refusal went nowhere (demo check, 20 Dec 2026). */}
          <ToastProvider>
            {children}
          </ToastProvider>
        </AuthProvider>
</body>
    </html>
  );
}