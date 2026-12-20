import React from 'react';
import AppLayout from '@/components/AppLayout';
import SiteOperationsContent from './components/SiteOperationsContent';

export default function SiteOperationsDetailPage() {
  return (
    <AppLayout currentPath="/site-operations-detail">
      <SiteOperationsContent />
    </AppLayout>
  );
}