import type { HealthStatus, IncidentStatus, ServiceStatus } from '@pulseboard/shared';

export type BadgeStatus = ServiceStatus | IncidentStatus | HealthStatus;

export interface StatusBadgeProps {
  readonly status: BadgeStatus;
}

const STATUS_LABELS: Record<BadgeStatus, string> = {
  healthy: 'Healthy',
  stale: 'Stale',
  unknown: 'Unknown',
  open: 'Open',
  resolved: 'Resolved',
  ok: 'OK',
  degraded: 'Degraded',
  unavailable: 'Unavailable',
};

/**
 * Conveys operational status through shape, text, and color together
 * (accessibility-inclusive-design: never rely on color alone).
 */
export function StatusBadge({ status }: StatusBadgeProps) {
  return (
    <span className="status-badge" data-status={status}>
      <span className="status-indicator" aria-hidden="true" />
      <span>{STATUS_LABELS[status]}</span>
    </span>
  );
}
