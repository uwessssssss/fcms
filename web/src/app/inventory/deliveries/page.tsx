import React from 'react';
import AppLayout from '@/components/AppLayout';
import DeliveriesContent from './components/DeliveriesContent';

export default function DeliveriesPage() {
  return (
    <AppLayout currentPath="/inventory/deliveries">
      <DeliveriesContent />
    </AppLayout>
  );
}
