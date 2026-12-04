import React from 'react';
import Link from 'next/link';
import Icon from '@/components/ui/AppIcon';

interface MetricCardProps {
  label: string;
  value: string;
  unit?: string;
  subtext?: string;
  trend?: { value: string; direction: 'up' | 'down' | 'neutral'; positive: boolean };
  alert?: boolean;
  warning?: boolean;
  icon?: string;
  className?: string;
  featured?: boolean;
  accentColor?: string;
  /** Where the figure comes from: the card opens it. */
  href?: string;
}

export default function MetricCard({
  label,
  value,
  unit,
  subtext,
  trend,
  alert,
  warning,
  icon,
  className = '',
  featured = false,
  accentColor,
  href,
}: MetricCardProps) {
  const color = alert
    ? 'var(--status-offline)'
    : warning
    ? 'var(--warning)' : accentColor ??'var(--primary)';

  const borderColor = alert
    ? 'color-mix(in srgb, var(--status-offline) 25%, transparent)'
    : warning
    ? 'color-mix(in srgb, var(--warning) 25%, transparent)'
    : 'rgb(var(--overlay-rgb) / 0.06)';

  const glowClass = alert ? 'glow-danger' : warning ? 'glow-warning' : '';

  // It lifts on hover only when it opens something: a card that moved under
  // the pointer and did nothing promised a click it did not keep.
  const card = (
    <div
      className={`relative overflow-hidden flex flex-col gap-3 p-5 rounded-2xl transition-all duration-200 ${href ? 'hover:translate-y-[-2px]' : ''} ${glowClass} ${className}`}
      style={{
        background: 'var(--card)',
        border: `1px solid ${borderColor}`,
      }}
    >

      <div className="flex items-start justify-between gap-2 relative">
        <p className="text-xs font-medium" style={{ color: 'var(--muted-foreground)' }}>
          {label}
        </p>
        {icon && (
          <div
            className="p-2 rounded-xl shrink-0"
            style={{
              backgroundColor: `color-mix(in srgb, ${color} 8%, transparent)`,
              border: `1px solid color-mix(in srgb, ${color} 15%, transparent)`,
            }}
          >
            <Icon
              name={icon as Parameters<typeof Icon>[0]['name']}
              size={15}
              style={{ color } as React.CSSProperties}
            />
          </div>
        )}
      </div>

      <div className="flex items-end gap-2 relative">
        <span
          className={`font-mono-nums font-bold leading-none tracking-tight ${featured ? 'text-2xl sm:text-hero-xl' : 'text-2xl'}`}
          style={{ color: alert ? 'var(--status-offline)' : warning ? 'var(--warning)' : 'var(--foreground)' }}
        >
          {value}
        </span>
        {unit && (
          <span className="text-sm font-medium mb-0.5" style={{ color: 'var(--muted-foreground)' }}>
            {unit}
          </span>
        )}
      </div>

      {subtext && (
        <p className="text-xs leading-relaxed relative" style={{ color: 'var(--muted-foreground)' }}>
          {subtext}
        </p>
      )}

      {trend && (
        <div
          className="flex items-center gap-1.5 px-2 py-1 rounded-lg w-fit relative"
          style={{
            backgroundColor: trend.positive ? 'color-mix(in srgb, var(--primary) 8%, transparent)' : 'color-mix(in srgb, var(--status-offline) 8%, transparent)',
            border: `1px solid ${trend.positive ? 'color-mix(in srgb, var(--primary) 15%, transparent)' : 'color-mix(in srgb, var(--status-offline) 15%, transparent)'}`,
          }}
        >
          <Icon
            name={
              trend.direction === 'up' ? 'ArrowTrendingUpIcon'
                : trend.direction === 'down' ? 'ArrowTrendingDownIcon' : 'MinusIcon'
            }
            size={12}
            className={trend.positive ? 'text-primary' : 'text-status-offline'}
          />
          <span
            className="text-xs font-semibold"
            style={{ color: trend.positive ? 'var(--primary)' : 'var(--status-offline)' }}
          >
            {trend.value}
          </span>
        </div>
      )}
    </div>
  );
  return href ? (
    <Link href={href} className="block rounded-2xl focus-visible:outline focus-visible:outline-2" aria-label={`${label}: ${value}. Open`}>
      {card}
    </Link>
  ) : card;
}
