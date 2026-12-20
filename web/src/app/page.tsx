import React from 'react';
import AppLayout from '@/components/AppLayout';
import DashboardContent from './components/DashboardContent';

export default function MultiSiteOverviewPage() {
  return (
    <AppLayout currentPath="/">
      <DashboardContent />
    </AppLayout>
  );
}