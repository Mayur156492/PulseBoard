import type { ServiceStatus } from '@pulseboard/shared';

export interface OverviewMetricsStripProps {
  readonly totalServices: number;
  readonly statusByServiceId: Readonly<Record<string, ServiceStatus>>;
  readonly totalOpenIncidents: number;
  readonly onOpenIncidentsClick: () => void;
}

/**
 * Compact operational summary strip answering "What is happening right now?"
 * at a glance without competing with the primary workspace.
 */
export function OverviewMetricsStrip({
  totalServices,
  statusByServiceId,
  totalOpenIncidents,
  onOpenIncidentsClick,
}: OverviewMetricsStripProps) {
  const statuses = Object.values(statusByServiceId);
  const healthyCount = statuses.filter((s) => s === 'healthy').length;
  const staleCount = statuses.filter((s) => s === 'stale').length;

  return (
    <section className="kpi-strip" aria-label="System summary">
      <div className="kpi-card">
        <span className="kpi-label">Registered services</span>
        <span className="kpi-value tabular">{totalServices}</span>
      </div>

      <div className="kpi-card" data-tone={healthyCount > 0 ? 'ok' : 'neutral'}>
        <span className="kpi-label">Healthy</span>
        <span className="kpi-value tabular">{healthyCount}</span>
      </div>

      <div className="kpi-card" data-tone={staleCount > 0 ? 'warn' : 'neutral'}>
        <span className="kpi-label">Stale</span>
        <span className="kpi-value tabular">{staleCount}</span>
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
