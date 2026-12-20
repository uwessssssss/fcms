import React from 'react';
import AppLayout from '@/components/AppLayout';
import TankInventoryContent from './components/TankInventoryContent';

export default function TankInventoryPage() {
  return (
    <AppLayout currentPath="/inventory/tanks">
      <TankInventoryContent />
    </AppLayout>
  );
}
