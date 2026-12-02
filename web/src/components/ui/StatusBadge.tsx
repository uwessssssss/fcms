import React from 'react';

type StatusType = 'active' | 'idle' | 'fault' | 'offline' | 'maintenance' | 'replenishing' | 'normal' | 'low' | 'critical';

interface StatusBadgeProps {
  status: StatusType;
  label?: string;
  size?: 'sm' | 'md';
  showDot?: boolean;
}

const statusConfig: Record<StatusType, { label: string; dotColor: string; bg: string; text: string; border: string }> = {
  active:       { label: 'Active',       dotColor: 'var(--primary)', bg: 'color-mix(in srgb, var(--primary) 10%, transparent)',   text: 'var(--primary)', border: 'color-mix(in srgb, var(--primary) 20%, transparent)' },
  idle:         { label: 'Idle',         dotColor: 'var(--muted-foreground)', bg: 'color-mix(in srgb, var(--muted-foreground) 10%, transparent)', text: 'var(--muted-foreground)', border: 'color-mix(in srgb, var(--muted-foreground) 20%, transparent)' },
  // A site with an open critical alert -- a low tank, an unexplained meter
  // difference -- not broken equipment; "Fault" sent people to the pumps.
  fault:        { label: 'Needs attention', dotColor: 'var(--warning)', bg: 'color-mix(in srgb, var(--warning) 10%, transparent)',  text: 'var(--warning)', border: 'color-mix(in srgb, var(--warning) 20%, transparent)' },
  // No nozzle on a shift: a station between shifts, not an error.
  offline:      { label: 'No shift open', dotColor: 'var(--muted-foreground)', bg: 'color-mix(in srgb, var(--muted-foreground) 10%, transparent)', text: 'var(--text-secondary)', border: 'color-mix(in srgb, var(--muted-foreground) 20%, transparent)' },
  maintenance:  { label: 'Maintenance',  dotColor: 'var(--status-maintenance)', bg: 'color-mix(in srgb, var(--status-maintenance) 10%, transparent)', text: 'var(--status-maintenance)', border: 'color-mix(in srgb, var(--status-maintenance) 20%, transparent)' },
  replenishing: { label: 'Replenishing', dotColor: 'var(--info-light)', bg: 'color-mix(in srgb, var(--info-light) 10%, transparent)',  text: 'var(--info-light)', border: 'color-mix(in srgb, var(--info-light) 20%, transparent)' },
  normal:       { label: 'Normal',       dotColor: 'var(--primary)', bg: 'color-mix(in srgb, var(--primary) 10%, transparent)',   text: 'var(--primary)', border: 'color-mix(in srgb, var(--primary) 20%, transparent)' },
  low:          { label: 'Low stock',    dotColor: 'var(--warning)', bg: 'color-mix(in srgb, var(--warning) 10%, transparent)',  text: 'var(--warning)', border: 'color-mix(in srgb, var(--warning) 20%, transparent)' },
  critical:     { label: 'Critical',     dotColor: 'var(--status-offline)', bg: 'color-mix(in srgb, var(--status-offline) 10%, transparent)',   text: 'var(--status-offline)', border: 'color-mix(in srgb, var(--status-offline) 20%, transparent)' },
};

export default function StatusBadge({ status, label, size = 'md', showDot = true }: StatusBadgeProps) {
  const cfg = statusConfig[status];
  const displayLabel = label ?? cfg.label;

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full font-semibold ${
        size === 'sm' ? 'px-2 py-0.5 text-xs' : 'px-2.5 py-1 text-xs'
      }`}
      style={{
        backgroundColor: cfg.bg,
        color: cfg.text,
        border: `1px solid ${cfg.border}`,
        letterSpacing: '0.01em',
      }}
    >
      {showDot && (
        <span
          className="rounded-full shrink-0"
          style={{
            width: size === 'sm' ? 5 : 6,
            height: size === 'sm' ? 5 : 6,
            backgroundColor: cfg.dotColor,
            boxShadow: `0 0 4px color-mix(in srgb, ${cfg.dotColor} 50%, transparent)`,
          }}
        />
      )}
      {displayLabel}
    </span>
  );
}