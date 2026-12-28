import type { ServiceRegistrationResponse, ServiceStatus } from '@pulseboard/shared';

export interface OverviewMetricsStripProps {
  readonly services: readonly ServiceRegistrationResponse[];
  readonly statusByServiceId: Readonly<Record<string, ServiceStatus>>;
  readonly totalOpenIncidents: number;
  readonly onOpenIncidentsClick: () => void;
}

/**
 * Compact operational summary strip answering "What is happening right now?"
 * at a glance. Every registered service is classified into exactly one of
 * Healthy, Stale, or Awaiting first heartbeat so the totals always reconcile.
 */
export function OverviewMetricsStrip({
  services,
  statusByServiceId,
  totalOpenIncidents,
  onOpenIncidentsClick,
}: OverviewMetricsStripProps) {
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
    <section className="kpi-strip" aria-label="System summary">
      <div className="kpi-card">
        <span className="kpi-label">Registered services</span>
        <span className="kpi-value tabular">{services.length}</span>
      </div>

      <div className="kpi-card" data-tone={healthyCount > 0 ? 'ok' : 'neutral'}>
        <span className="kpi-label">Healthy</span>
        <span className="kpi-value tabular">{healthyCount}</span>
      </div>

      <div className="kpi-card" data-tone={staleCount > 0 ? 'warn' : 'neutral'}>
        <span className="kpi-label">Stale</span>
        <span className="kpi-value tabular">{staleCount}</span>
      </div>

      <div className="kpi-card" data-tone="neutral">
        <span className="kpi-label">Awaiting first heartbeat</span>
        <span className="kpi-value tabular">{awaitingCount}</span>
      </div>

      <button
        type="button"
        className="kpi-card kpi-card-button"
        data-tone={totalOpenIncidents > 0 ? 'danger' : 'neutral'}
        onClick={onOpenIncidentsClick}
      >
        <span className="kpi-label">Open incidents</span>
        <span className="kpi-value tabular">{totalOpenIncidents}</span>
      </button>
    </section>
  );
}
