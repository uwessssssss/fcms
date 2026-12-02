import React from 'react';
import type { Metadata, Viewport } from 'next';
import { GeistSans } from 'geist/font/sans';
import { GeistMono } from 'geist/font/mono';
import '../styles/tailwind.css';
import { AuthProvider } from '@/context/AuthContext';
import { headers } from 'next/headers';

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
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body className={GeistSans.className}>
        <AuthProvider>
          {children}
        </AuthProvider>
</body>
    </html>
  );
}