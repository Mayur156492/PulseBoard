import type {
  IncidentResponse,
  MetricRuleOperator,
  ServiceRegistrationResponse,
  ServiceStatus,
} from '@pulseboard/shared';

import { StatusBadge } from './StatusBadge.js';

export interface ActiveIssuesBannerProps {
  readonly openIncidents: readonly IncidentResponse[];
  readonly services: readonly ServiceRegistrationResponse[];
  readonly statusByServiceId: Readonly<Record<string, ServiceStatus>>;
  readonly serviceNameById: Readonly<Record<string, string>>;
  readonly onOpenIncident: (incidentId: string, serviceId: string) => void;
  readonly onInspectService: (serviceId: string) => void;
}

const OP_SYMBOL: Readonly<Record<MetricRuleOperator, string>> = {
  gt: '>',
  gte: '>=',
  lt: '<',
  lte: '<=',
};

function formatElapsed(openedAt: number): string {
  const sec = Math.max(0, Math.round((Date.now() - openedAt) / 1000));
  if (sec < 60) return `${String(sec)}s`;
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `${String(mins)}m`;
  const hours = Math.floor(mins / 60);
  return `${String(hours)}h ${String(mins % 60)}m`;
}

function summarizeIncidentCause(incident: IncidentResponse): string {
  if (incident.incidentType === 'SERVICE_STALE') {
    return 'Stale heartbeat';
  }
  const firstRule = incident.evidence?.breachedRules[0];
  if (firstRule !== undefined) {
    const avgText = Number.isInteger(firstRule.observedAvg)
      ? String(firstRule.observedAvg)
      : firstRule.observedAvg.toFixed(2);
    const extra =
      incident.evidence!.breachedRules.length > 1
        ? ` (+${String(incident.evidence!.breachedRules.length - 1)} more)`
        : '';
    return `${firstRule.metric} avg ${avgText} ${OP_SYMBOL[firstRule.operator]} ${String(firstRule.threshold)}${extra}`;
  }
  return 'Metric threshold breached';
}

/**
 * Above-the-fold triage banner putting active incidents, affected services,
 * triggering evidence, and the primary investigation action first on Overview.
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
  const incidentServiceIds = new Set(openIncidents.map((i) => i.serviceId));
  const staleWithoutIncident = staleServices.filter((s) => !incidentServiceIds.has(s.id));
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

      <ul className="active-issues-list">
        {openIncidents.map((incident) => {
          const serviceName = serviceNameById[incident.serviceId] ?? incident.serviceId;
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
                <span className="active-issue-kind">{summarizeIncidentCause(incident)}</span>
                <span className="active-issue-elapsed tabular">
                  Opened {formatElapsed(incident.openedAt)} ago
                </span>
              </div>
              <div className="active-issue-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-compact"
                  onClick={() => onOpenIncident(incident.id, incident.serviceId)}
                >
                  Open incident
                </button>
              </div>
            </li>
          );
        })}

        {staleWithoutIncident.map((service) => (
          <li key={service.id} className="active-issue-row">
            <div className="active-issue-main">
              <StatusBadge status="stale" />
              <span className="active-issue-service">{service.name}</span>
              <span className="active-issue-kind">Heartbeat overdue</span>
            </div>
            <div className="active-issue-actions">
              <button
                type="button"
                className="btn btn-secondary btn-compact"
                onClick={() => onInspectService(service.id)}
              >
                Inspect service
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
