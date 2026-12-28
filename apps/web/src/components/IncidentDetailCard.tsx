import {
  formatServerTimestamp,
  toServerTimestamp,
  type ChangeMarkerResponse,
  type IncidentResponse,
  type ServiceImpactResponse,
} from '@pulseboard/shared';
import { useEffect, useState } from 'react';

import { describeApiError, type ApiClient } from '../api/client.js';
import {
  describeUpstreamClue,
  formatExactUtc,
  formatLocalDateTime,
} from '../utils/format.js';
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
      readonly markers: readonly ChangeMarkerResponse[];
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
  if (incident.evidence !== undefined && incident.evidence.breachedRules.length > 0) {
    const parts = incident.evidence.breachedRules.map((b) => {
      const op =
        b.operator === 'gt'
          ? '>'
          : b.operator === 'gte'
            ? '>='
            : b.operator === 'lt'
              ? '<'
              : '<=';
      const avgText = Number.isInteger(b.observedAvg)
        ? String(b.observedAvg)
        : b.observedAvg.toFixed(2);
      return `${b.metric} avg ${avgText} ${op} ${String(b.threshold)} (${String(b.sampleCount)} ${b.sampleCount === 1 ? 'sample' : 'samples'})`;
    });
    return `Breached threshold: ${parts.join('; ')}.`;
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
  const [copiedId, setCopiedId] = useState(false);

  useEffect(() => {
    setCopiedId(false);
  }, [incidentId]);

  const handleCopyIncidentId = async (): Promise<void> => {
    if (
      typeof navigator === 'undefined' ||
      navigator.clipboard === undefined ||
      typeof navigator.clipboard.writeText !== 'function'
    ) {
      setCopiedId(false);
      return;
    }
    try {
      await navigator.clipboard.writeText(incidentId);
      setCopiedId(true);
    } catch {
      setCopiedId(false);
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setState({ kind: 'loading' });

    const load = async (): Promise<void> => {
      try {
        const incident = await client.getIncident(incidentId, controller.signal);
        if (!active) return;

        const [impact, markerResult] = await Promise.all([
          client.getServiceImpact(incident.serviceId, controller.signal).catch(() => null),
          client
            .listChangeMarkers(
              incident.serviceId,
              {
                from: Math.max(0, incident.openedAt - 3_600_000),
                to: (incident.resolvedAt ?? Date.now()) + 300_000,
                limit: 20,
              },
              controller.signal,
            )
            .catch(() => ({ markers: [] as readonly ChangeMarkerResponse[] })),
        ]);
        if (!active) return;
        setState({ kind: 'ready', incident, impact, markers: markerResult.markers });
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
      <div className="incident-detail-topbar">
        <h3 id="incident-detail-heading" className="incident-eyebrow">
          Incident detail
        </h3>
        <button
          type="button"
          className="btn btn-secondary btn-compact"
          aria-label="Close incident detail"
          onClick={onClose}
        >
          Close
        </button>
      </div>

      {state.kind === 'loading' && <p className="state-message">Loading incident detail…</p>}

      {state.kind === 'error' && (
        <div role="alert" className="state-message" data-testid="incident-error-recovery">
          <p>{state.message}</p>
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            style={{ marginTop: '0.5rem' }}
            onClick={onClose}
          >
            View all incidents
          </button>
        </div>
      )}

      {state.kind === 'ready' && (
        <>
          <div className="incident-lead-block" data-testid="incident-headline-summary">
            <div className="incident-lead-top">
              <StatusBadge status={state.incident.status} />
              <strong className="incident-lead-title">
                <button
                  type="button"
                  className="link-button"
                  onClick={() => onInspectService(state.incident.serviceId)}
                >
                  {serviceNameById[state.incident.serviceId] ?? state.incident.serviceId}
                </button>{' '}
                —{' '}
                {state.incident.incidentType === 'SERVICE_STALE'
                  ? 'Stale heartbeat'
                  : 'Metric threshold breached'}
              </strong>
            </div>
            <p
              className="incident-lead-when tabular"
              title={formatServerTimestamp(toServerTimestamp(state.incident.openedAt))}
            >
              Opened {new Date(state.incident.openedAt).toLocaleString()}
              {state.incident.resolvedAt !== null
                ? ` · Resolved in ${formatDuration(state.incident.openedAt, state.incident.resolvedAt)}`
                : ` · Ongoing (${formatDuration(state.incident.openedAt, Date.now())} elapsed)`}
            </p>
          </div>

          <div className="incident-evidence-bar">
            <p className="incident-evidence" data-testid="incident-evidence-summary">
              {describeIncidentEvidence(state.incident)}
            </p>
            <div className="incident-evidence-buttons">
              <button
                type="button"
                className="btn btn-primary btn-compact"
                onClick={() => {
                  const section =
                    state.incident.incidentType === 'SERVICE_STALE' ? 'heartbeat' : 'metrics';
                  const evidenceMetric = state.incident.evidence?.initiatingMetric;
                  const maybeLegacyMetric = (state.incident as { readonly metric?: unknown }).metric;
                  const metric =
                    evidenceMetric !== undefined && evidenceMetric.trim().length > 0
                      ? evidenceMetric.trim()
                      : typeof maybeLegacyMetric === 'string' && maybeLegacyMetric.trim().length > 0
                        ? maybeLegacyMetric.trim()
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
              {state.incident.evidence !== undefined &&
                state.incident.evidence.breachedRules.length > 1 &&
                onInspectEvidence !== undefined &&
                state.incident.evidence.breachedRules.map((rule) => (
                  <button
                    key={rule.ruleId}
                    type="button"
                    className="btn btn-secondary btn-compact"
                    onClick={() =>
                      onInspectEvidence({
                        serviceId: state.incident.serviceId,
                        section: 'metrics',
                        metric: rule.metric,
                      })
                    }
                  >
                    Inspect {rule.metric}
                  </button>
                ))}
            </div>
          </div>

          {state.impact !== null && state.impact.affectedUpstream.length > 0 && (
            <div className="root-cause-banner" role="status">
              <strong>Upstream clue:</strong>{' '}
              {state.impact.affectedUpstream.map((node, index) => (
                <span key={node.id}>
                  {index > 0 ? '; ' : ''}
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => onInspectService(node.id)}
                  >
                    {node.name}
                  </button>{' '}
                  ({describeUpstreamClue(node.status, node.openIncidentCount)})
                </span>
              ))}
            </div>
          )}

          <ol className="incident-timeline" aria-label="Incident recovery timeline">
            {(() => {
              type TimelineItem = {
                readonly key: string;
                readonly timestamp: number;
                readonly title: string;
                readonly step?: string;
                readonly timeLabel: string;
                readonly utcTitle: string;
              };
              const entries: TimelineItem[] = [
                {
                  key: 'opened',
                  timestamp: state.incident.openedAt,
                  title: 'Incident detected and opened',
                  timeLabel: formatLocalDateTime(state.incident.openedAt),
                  utcTitle: formatExactUtc(state.incident.openedAt),
                },
                ...state.markers.map((marker) => ({
                  key: `marker-${marker.id}`,
                  timestamp: marker.timestamp,
                  title: `${marker.kind === 'deployment' ? 'Deployment' : 'Config change'}: ${marker.title}${marker.version !== undefined ? ` (${marker.version})` : ''}`,
                  step: 'change-marker',
                  timeLabel: formatLocalDateTime(marker.timestamp),
                  utcTitle: formatExactUtc(marker.timestamp),
                })),
              ];
              if (state.incident.resolvedAt !== null) {
                entries.push({
                  key: 'resolved',
                  timestamp: state.incident.resolvedAt,
                  title: 'Service recovered and incident resolved',
                  step: 'resolved',
                  timeLabel: formatLocalDateTime(state.incident.resolvedAt),
                  utcTitle: formatExactUtc(state.incident.resolvedAt),
                });
              }
              entries.sort((a, b) => a.timestamp - b.timestamp);

              return (
                <>
                  {entries.map((entry) => (
                    <li
                      key={entry.key}
                      className="timeline-step"
                      {...(entry.step !== undefined ? { 'data-step': entry.step } : {})}
                    >
                      <span className="timeline-title">{entry.title}</span>
                      <span className="timeline-time tabular" title={entry.utcTitle}>
                        {entry.timeLabel}
                      </span>
                    </li>
                  ))}
                  {state.incident.resolvedAt === null && (
                    <li className="timeline-step" data-step="pending">
                      <span className="timeline-title">Awaiting service recovery</span>
                      <span className="timeline-time">In progress</span>
                    </li>
                  )}
                </>
              );
            })()}
          </ol>

          <div className="incident-secondary-meta" data-testid="incident-secondary-meta">
            <span className="incident-meta-label">Incident ID</span>
            <code className="mono-id incident-id-code" data-testid="incident-id-value">
              {incidentId}
            </code>
            <button
              type="button"
              className="btn btn-ghost btn-compact"
              onClick={() => void handleCopyIncidentId()}
            >
              {copiedId ? 'Copied ID' : 'Copy ID'}
            </button>
            <span className="incident-type-tag mono-cell">{state.incident.incidentType}</span>
          </div>
        </>
      )}
    </article>
  );
}
