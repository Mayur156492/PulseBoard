import {
  formatServerTimestamp,
  toServerTimestamp,
  type IncidentResponse,
  type ServiceImpactResponse,
} from '@pulseboard/shared';
import { useEffect, useState } from 'react';

import { describeApiError, type ApiClient } from '../api/client.js';
import { StatusBadge } from './StatusBadge.js';

export interface IncidentEvidenceRequest {
  readonly serviceId: string;
  readonly section: 'heartbeat' | 'metrics';
  readonly metric?: string;
}

export interface IncidentDetailCardProps {
  readonly client: ApiClient;
  readonly incidentId: string;
  readonly serviceNameById: Readonly<Record<string, string>>;
  readonly refreshToken: number;
  readonly onInspectService: (serviceId: string) => void;
  readonly onInspectEvidence?: (target: IncidentEvidenceRequest) => void;
  readonly onClose: () => void;
}

type LoadState =
  | { readonly kind: 'loading' }
  | {
      readonly kind: 'ready';
      readonly incident: IncidentResponse;
      readonly impact: ServiceImpactResponse | null;
    }
  | { readonly kind: 'error'; readonly message: string };

function formatDuration(openedAt: number, resolvedAt: number): string {
  const diffSec = Math.max(0, Math.round((resolvedAt - openedAt) / 1000));
  const hours = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  if (hours > 0) return `${String(hours)}h ${String(mins)}m ${String(secs)}s`;
  if (mins > 0) return `${String(mins)}m ${String(secs)}s`;
  return `${String(secs)}s`;
}

function describeIncidentEvidence(incident: IncidentResponse): string {
  if (incident.incidentType === 'SERVICE_STALE') {
    return 'No heartbeat received within the configured staleness threshold (30s).';
  }
  return 'Aggregated service metric breached a configured deterministic threshold rule.';
}

export function IncidentDetailCard({
  client,
  incidentId,
  serviceNameById,
  refreshToken,
  onInspectService,
  onInspectEvidence,
  onClose,
}: IncidentDetailCardProps) {
  const [state, setState] = useState<LoadState>({ kind: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setState({ kind: 'loading' });

    const load = async (): Promise<void> => {
      try {
        const incident = await client.getIncident(incidentId, controller.signal);
        if (!active) return;

        let impact: ServiceImpactResponse | null = null;
        try {
          impact = await client.getServiceImpact(incident.serviceId, controller.signal);
        } catch {
          // Impact context is supplementary; still render the incident itself.
        }
        if (!active) return;
        setState({ kind: 'ready', incident, impact });
      } catch (error) {
        if (!active || controller.signal.aborted) return;
        setState({ kind: 'error', message: describeApiError(error) });
      }
    };

    void load();

    return () => {
      active = false;
      controller.abort();
    };
  }, [client, incidentId, refreshToken]);

  return (
    <article className="incident-detail-card" aria-labelledby="incident-detail-heading">
      <div className="panel-header">
        <div>
          <h3 id="incident-detail-heading">Incident detail</h3>
          <p className="panel-subtitle mono-id">{incidentId}</p>
        </div>
        <button
          type="button"
          className="btn btn-ghost"
          aria-label="Close incident detail"
          onClick={onClose}
        >
          Close
        </button>
      </div>

      {state.kind === 'loading' && <p className="state-message">Loading incident detail…</p>}

      {state.kind === 'error' && (
        <p role="alert" className="state-message">
          {state.message}
        </p>
      )}

      {state.kind === 'ready' && (
        <>
          <dl className="meta-grid">
            <div>
              <dt>Status</dt>
              <dd>
                <StatusBadge status={state.incident.status} />
              </dd>
            </div>
            <div>
              <dt>Affected service</dt>
              <dd>
                <button
                  type="button"
                  className="link-button"
                  onClick={() => onInspectService(state.incident.serviceId)}
                >
                  {serviceNameById[state.incident.serviceId] ?? state.incident.serviceId}
                </button>
              </dd>
            </div>
            <div>
              <dt>Incident type</dt>
              <dd className="mono-cell">{state.incident.incidentType}</dd>
            </div>
            <div>
              <dt>Duration</dt>
              <dd className="tabular">
                {state.incident.resolvedAt !== null
                  ? formatDuration(state.incident.openedAt, state.incident.resolvedAt)
                  : `Ongoing (${formatDuration(state.incident.openedAt, Date.now())} elapsed)`}
              </dd>
            </div>
          </dl>

          <div className="incident-detail-actions">
            <p className="incident-evidence">{describeIncidentEvidence(state.incident)}</p>
            <button
              type="button"
              className="btn btn-secondary btn-compact"
              onClick={() => {
                const section =
                  state.incident.incidentType === 'SERVICE_STALE' ? 'heartbeat' : 'metrics';
                const maybeMetric = (state.incident as { readonly metric?: unknown }).metric;
                const metric =
                  typeof maybeMetric === 'string' && maybeMetric.trim().length > 0
                    ? maybeMetric.trim()
                    : undefined;
                if (onInspectEvidence !== undefined) {
                  onInspectEvidence({
                    serviceId: state.incident.serviceId,
                    section,
                    ...(metric !== undefined ? { metric } : {}),
                  });
                } else {
                  onInspectService(state.incident.serviceId);
                }
              }}
            >
              {state.incident.incidentType === 'SERVICE_STALE'
                ? 'Inspect service heartbeat'
                : 'Inspect service metrics'}
            </button>
          </div>

          {state.impact !== null && state.impact.affectedUpstream.length > 0 && (
            <div className="root-cause-banner" role="status">
              <strong>Correlated upstream degradation:</strong>{' '}
              {state.impact.affectedUpstream.map((node, index) => (
                <span key={node.id}>
                  {index > 0 ? ', ' : ''}
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => onInspectService(node.id)}
                  >
                    {node.name}
                  </button>{' '}
                  ({node.status})
                </span>
              ))}
            </div>
          )}

          <ol className="incident-timeline" aria-label="Incident recovery timeline">
            <li className="timeline-step">
              <span className="timeline-title">Incident detected and opened</span>
              <span className="timeline-time tabular">
                {formatServerTimestamp(toServerTimestamp(state.incident.openedAt))}
              </span>
            </li>
            {state.incident.resolvedAt !== null ? (
              <li className="timeline-step" data-step="resolved">
                <span className="timeline-title">Service recovered and incident resolved</span>
                <span className="timeline-time tabular">
                  {formatServerTimestamp(toServerTimestamp(state.incident.resolvedAt))}
                </span>
              </li>
            ) : (
              <li className="timeline-step" data-step="pending">
                <span className="timeline-title">Awaiting service recovery</span>
                <span className="timeline-time">In progress</span>
              </li>
            )}
          </ol>
        </>
      )}
    </article>
  );
}
