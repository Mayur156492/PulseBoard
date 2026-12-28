import type { ServiceRegistrationResponse, ServiceStatus } from '@pulseboard/shared';

export interface OverviewMetricsStripProps {
  readonly services: readonly ServiceRegistrationResponse[];
  readonly statusByServiceId: Readonly<Record<string, ServiceStatus>>;
  readonly totalOpenIncidents: number;
  readonly onOpenIncidentsClick: () => void;
}

/**
 * Compact single-line fleet summary replacing the 5-card KPI strip.
 * Keeps heartbeat liveness counts explicitly separate from incident counts.
 */
export function OverviewMetricsStrip({
  services,
  statusByServiceId,
  totalOpenIncidents,
  onOpenIncidentsClick,
}: OverviewMetricsStripProps) {
  if (services.length === 0) {
    return null;
  }

  let healthyCount = 0;
  let staleCount = 0;
  let awaitingCount = 0;

  for (const service of services) {
    const status = statusByServiceId[service.id] ?? 'unknown';
    if (status === 'healthy') {
      healthyCount += 1;
    } else if (status === 'stale') {
      staleCount += 1;
    } else {
      awaitingCount += 1;
    }
  }

  return (
    <section className="fleet-summary-bar" aria-label="System summary">
      <div className="fleet-summary-group tabular">
        <span className="fleet-stat">
          <strong>{services.length}</strong>{' '}
          {services.length === 1 ? 'service' : 'services'}
        </span>
        <span className="fleet-divider" aria-hidden="true">|</span>
        <span className="fleet-group-label">Heartbeat:</span>
        <span className="fleet-stat" data-tone={healthyCount > 0 ? 'ok' : 'neutral'}>
          <strong>{healthyCount}</strong> healthy
        </span>
        <span className="fleet-stat" data-tone={staleCount > 0 ? 'warn' : 'neutral'}>
          <strong>{staleCount}</strong> stale
        </span>
        <span className="fleet-stat" data-tone="neutral">
          <strong>{awaitingCount}</strong> awaiting
        </span>
      </div>

      <button
        type="button"
        className="fleet-incidents-btn tabular"
        data-tone={totalOpenIncidents > 0 ? 'danger' : 'neutral'}
        onClick={onOpenIncidentsClick}
      >
        <strong>{totalOpenIncidents}</strong>{' '}
        {totalOpenIncidents === 1 ? 'open incident' : 'open incidents'}
      </button>
    </section>
  );
}
