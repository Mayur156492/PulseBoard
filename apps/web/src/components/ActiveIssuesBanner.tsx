import type { IncidentResponse, ServiceRegistrationResponse, ServiceStatus } from '@pulseboard/shared';

import { StatusBadge } from './StatusBadge.js';

export interface ActiveIssuesBannerProps {
  readonly openIncidents: readonly IncidentResponse[];
  readonly services: readonly ServiceRegistrationResponse[];
  readonly statusByServiceId: Readonly<Record<string, ServiceStatus>>;
  readonly serviceNameById: Readonly<Record<string, string>>;
  readonly onOpenIncident: (incidentId: string, serviceId: string) => void;
  readonly onInspectService: (serviceId: string) => void;
}

function formatElapsed(openedAt: number): string {
  const sec = Math.max(0, Math.round((Date.now() - openedAt) / 1000));
  if (sec < 60) return `${String(sec)}s`;
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `${String(mins)}m`;
  const hours = Math.floor(mins / 60);
  return `${String(hours)}h ${String(mins % 60)}m`;
}

/**
 * Above-the-fold triage banner putting active incidents and affected services
 * first on Overview, with a calm empty state when everything is healthy.
 */
export function ActiveIssuesBanner({
  openIncidents,
  services,
  statusByServiceId,
  serviceNameById,
  onOpenIncident,
  onInspectService,
}: ActiveIssuesBannerProps) {
  const staleServices = services.filter((s) => statusByServiceId[s.id] === 'stale');
  const affectedServiceIds = new Set<string>([
    ...openIncidents.map((i) => i.serviceId),
    ...staleServices.map((s) => s.id),
  ]);

  if (openIncidents.length === 0 && staleServices.length === 0) {
    return (
      <section
        className="calm-banner"
        aria-label="Active issues"
        data-testid="calm-system-state"
      >
        <StatusBadge status="healthy" />
        <p className="calm-banner-text">
          All systems calm — no active incidents or stale services.
        </p>
      </section>
    );
  }

  return (
    <section
      className="active-issues-panel"
      aria-labelledby="active-issues-heading"
      data-testid="active-issues-panel"
    >
      <div className="active-issues-header">
        <div>
          <h2 id="active-issues-heading">Active issues</h2>
          <p className="panel-subtitle">
            {openIncidents.length} open incident{openIncidents.length === 1 ? '' : 's'} affecting{' '}
            {affectedServiceIds.size} service{affectedServiceIds.size === 1 ? '' : 's'}
          </p>
        </div>
      </div>

      {openIncidents.length > 0 && (
        <ul className="active-issues-list">
          {openIncidents.map((incident) => {
            const serviceName = serviceNameById[incident.serviceId] ?? incident.serviceId;
            const kindLabel =
              incident.incidentType === 'SERVICE_STALE'
                ? 'Stale heartbeat'
                : 'Metric threshold breached';
            return (
              <li key={incident.id} className="active-issue-row">
                <div className="active-issue-main">
                  <StatusBadge status="open" />
                  <button
                    type="button"
                    className="link-button active-issue-service"
                    onClick={() => onInspectService(incident.serviceId)}
                  >
                    {serviceName}
                  </button>
                  <span className="active-issue-kind">{kindLabel}</span>
                  <span className="active-issue-elapsed tabular">
                    {formatElapsed(incident.openedAt)} ago
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-compact"
                  onClick={() => onOpenIncident(incident.id, incident.serviceId)}
                >
                  Open incident
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
