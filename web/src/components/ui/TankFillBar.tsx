import React from 'react';

interface TankFillBarProps {
  /**
   * Called two different ways across the app: `percentage` on the dashboard
   * and `fillPct` on site operations. One of those was always undefined, so
   * the bar rendered at NaN% -- which draws as empty, making a full tank look
   * like an empty one.
   *
   * Both are accepted. `status`, where given, overrides the band the
   * percentage would choose: a tank being refilled is blue rather than red,
   * because a delivery in progress is not an alarm.
   */
  percentage?: number;
  fillPct?: number;
  status?: 'normal' | 'low' | 'critical' | 'replenishing';
  height?: number;
  showLabel?: boolean;
  animated?: boolean;
}

/**
 * The band. With a status (fn_tank_status), the status decides: critical is the
 * tank at or below its own reorder level, whatever percentage that is. Without
 * one, the percentage alone, as before.
 */
function band(pct: number, status?: TankFillBarProps['status']): number {
  if (status === 'critical') return 0;
  if (status === 'low') return 20;
  if (status === 'normal') return Math.max(pct, 31);
  return pct;
}

function getTankColor(pct: number): string {
  if (pct <= 15) return 'var(--status-offline)';
  if (pct <= 30) return 'var(--warning)';
  if (pct <= 50) return 'var(--caution)';
  return 'var(--primary)';
}

function getTankGradient(pct: number): string {
  if (pct <= 15) return 'var(--danger-strong)';
  if (pct <= 30) return 'var(--warning-deep)';
  if (pct <= 50) return 'var(--caution-deep)';
  return 'var(--primary-deep)';
}

export default function TankFillBar({ percentage, fillPct, status, height = 8, showLabel = false, animated = true }: TankFillBarProps) {
  const raw = percentage ?? fillPct ?? 0;
  const clampedPct = Math.min(100, Math.max(0, Number.isFinite(raw) ? raw : 0));
  const color =
    status === 'replenishing' ? 'var(--info-light)' : getTankColor(band(clampedPct, status));
  const gradient =
    status === 'replenishing'
      ? 'var(--info)'
      : getTankGradient(band(clampedPct, status));

  return (
    <div className="w-full">
      <div
        className="w-full rounded-full overflow-hidden"
        style={{
          height,
          backgroundColor: 'rgb(var(--overlay-rgb) / 0.06)',
          boxShadow: 'inset 0 1px 3px rgba(0,0,0,0.4)',
        }}
      >
        <div
          className={animated ? 'tank-fill-bar rounded-full' : 'rounded-full'}
          style={{
            width: `${clampedPct}%`,
            height: '100%',
            background: gradient,
            boxShadow: `0 0 10px color-mix(in srgb, ${color} 31%, transparent)`,
          }}
        />
      </div>
      {showLabel && (
        <div className="flex justify-between mt-1.5">
          <span
            className="text-xs font-mono-nums font-semibold"
            style={{ color }}
          >
            {clampedPct}%
          </span>
        </div>
      )}
    </div>
  );
}