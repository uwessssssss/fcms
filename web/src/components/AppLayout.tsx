'use client';
import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Sidebar from './Sidebar';
import Topbar from './Topbar';
import OfflineBar from './OfflineBar';
import { isSignedIn } from '@/lib/api';

interface AppLayoutProps {
  children: React.ReactNode;
  currentPath?: string;
}

export default function AppLayout({ children, currentPath }: AppLayoutProps) {
  // No session, no app: there was no guard at all, so a signed-out visitor at
  // any address got the whole shell with an error in every panel. (W4)
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    if (!isSignedIn()) router.replace('/sign-up-login-screen');
    else setReady(true);
  }, [router]);
  // The offline shell (public/sw.js): screens opened once still open when
  // the forecourt loses its connection. Production builds only, so a
  // developer never runs yesterday's code from the cache.
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  }, []);

  if (!ready) return <div className="h-screen" style={{ backgroundColor: 'var(--background)' }} />;

  return (
    <div className="flex h-screen overflow-hidden" style={{ backgroundColor: 'var(--background)' }}>
      <Sidebar currentPath={currentPath} mobileOpen={menuOpen} onNavigate={() => setMenuOpen(false)} />
      {menuOpen && (
        <div className="lg:hidden fixed inset-0 z-40" style={{ background: 'rgba(0,0,0,0.55)' }}
             onClick={() => setMenuOpen(false)} aria-hidden="true" />
      )}
      <div className="flex flex-col flex-1 min-w-0 overflow-hidden">
        <Topbar onMenu={() => setMenuOpen(true)} />
        <OfflineBar />
        <main
          className="flex-1 overflow-y-auto scrollbar-thin"
          style={{
            background: 'var(--background)',
          }}
        >
          <div className="px-4 sm:px-6 lg:px-8 xl:px-10 2xl:px-12 py-5 sm:py-7 max-w-screen-2xl mx-auto">
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}