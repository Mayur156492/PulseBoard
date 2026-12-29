import type { IncidentResponse, ServiceImpactResponse } from '@pulseboard/shared';
import { useEffect, useState } from 'react';

import type { ApiClient } from '../api/client.js';
import type { RealtimeConnectionStatus } from '../api/realtime.js';
import { describeUpstreamClue, formatExactUtc, formatLocalDateTime } from '../utils/format.js';
import { StatusBadge } from './StatusBadge.js';

export interface LiveActivityEntry {
  readonly id: string;
  readonly timestamp: number;
  readonly kind: 'service' | 'heartbeat' | 'measurement' | 'incident_open' | 'incident_resolved';
  readonly serviceName: string;
  readonly summary: string;
}

export interface OverviewSideRailProps {
  readonly client: ApiClient;
  readonly refreshToken: number;
  readonly selectedServiceId: string | null;
  readonly serviceNameById: Readonly<Record<string, string>>;
  readonly liveEvents: readonly LiveActivityEntry[];
  readonly streamStatus: RealtimeConnectionStatus | null;
  readonly onOpenIncident: (incidentId: string, serviceId: string) => void;
  readonly onSelectService: (serviceId: string) => void;
  readonly onOpenIncidentsView: () => void;
  readonly onOpenDependenciesView: () => void;
}

export function OverviewSideRail({
  client,
  refreshToken,
  selectedServiceId,
  serviceNameById,
  liveEvents,
  streamStatus,
  onOpenIncident,
  onSelectService,
  onOpenIncidentsView,
  onOpenDependenciesView,
}: OverviewSideRailProps) {
  const [recentIncidents, setRecentIncidents] = useState<readonly IncidentResponse[]>([]);
  const [impact, setImpact] = useState<ServiceImpactResponse | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    void client
      .listIncidents({ limit: 5 }, controller.signal)
      .then((res) => {
        if (active) setRecentIncidents(res.incidents);
      })
      .catch(() => {
        // Non-blocking rail summary
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [client, refreshToken]);

  useEffect(() => {
    if (selectedServiceId === null) {
      setImpact(null);
      return;
    }
    const controller = new AbortController();
    let active = true;
    void client
      .getServiceImpact(selectedServiceId, controller.signal)
      .then((res) => {
        if (active) setImpact(res);
      })
      .catch(() => {
        if (active) setImpact(null);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [client, selectedServiceId, refreshToken]);

  const selectedServiceName =
    selectedServiceId !== null
      ? (serviceNameById[selectedServiceId] ?? selectedServiceId)
      : null;

  return (
    <>
      {/* 1. Live WebSocket activity stream */}
      <section
        className="panel rail-card"
        aria-label="Live event stream"
        data-testid="live-activity-card"
      >
        <div className="rail-card-header">
          <h3>Live activity</h3>
          <span
            className="rail-stream-pill"
            data-tone={streamStatus === 'connected' ? 'ok' : 'neutral'}
          >
            <span
              className="status-dot"
              data-tone={streamStatus === 'connected' ? 'ok' : 'neutral'}
              aria-hidden="true"
            />
            {streamStatus === 'connected'
              ? 'Streaming'
              : streamStatus === 'reconnecting'
                ? 'Reconnecting'
                : 'Standby'}
          </span>
        </div>

        {liveEvents.length === 0 ? (
          <p className="rail-empty">
            Listening for live heartbeats, measurements, and incident updates.
          </p>
        ) : (
          <ol className="rail-activity-list">
            {liveEvents.map((entry) => (
              <li key={entry.id} className="rail-activity-item" data-kind={entry.kind}>
                <span className="rail-activity-dot" aria-hidden="true" />
                <div className="rail-activity-body">
                  <span className="rail-activity-service">{entry.serviceName}</span>
                  <span className="rail-activity-summary">{entry.summary}</span>
                </div>
                <span
                  className="rail-activity-time tabular"
                  title={formatExactUtc(entry.timestamp)}
                >
                  {new Date(entry.timestamp).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })}
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>

      {/* 2. Recent fleet incidents */}
      <section
        className="panel rail-card"
        aria-label="Recent fleet incidents"
        data-testid="recent-incidents-card"
      >
        <div className="rail-card-header">
          <h3>Recent incidents</h3>
          <button
            type="button"
            className="link-button rail-header-link"
            onClick={onOpenIncidentsView}
          >
            All history
          </button>
        </div>

        {recentIncidents.length === 0 ? (
          <p className="rail-empty">No incidents recorded across the fleet.</p>
        ) : (
          <ul className="rail-incident-list">
            {recentIncidents.map((incident) => {
              const svcName = serviceNameById[incident.serviceId] ?? incident.serviceId;
              const kindLabel =
                incident.incidentType === 'SERVICE_STALE'
                  ? 'Stale heartbeat'
                  : 'Metric threshold';
              return (
                <li key={incident.id} className="rail-incident-item">
                  <div className="rail-incident-top">
                    <StatusBadge status={incident.status} />
                    <span
                      className="rail-activity-time tabular"
                      title={formatExactUtc(incident.openedAt)}
                    >
                      {formatLocalDateTime(incident.openedAt)}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="link-button rail-incident-btn"
                    onClick={() => onOpenIncident(incident.id, incident.serviceId)}
                  >
                    {svcName} — {kindLabel}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* 3. Selected service dependency context */}
      {selectedServiceName !== null && impact !== null && (
        <section
          className="panel rail-card"
          aria-label="Selected service dependencies"
          data-testid="selected-service-deps-card"
        >
          <div className="rail-card-header">
            <h3>Dependencies</h3>
            <button
              type="button"
              className="link-button rail-header-link"
              onClick={onOpenDependenciesView}
            >
              Open topology
            </button>
          </div>
          <p className="rail-dep-subject">{selectedServiceName}</p>
          <dl className="rail-dep-list">
            <div>
              <dt>Depends on</dt>
              <dd>
                {impact.upstream.length === 0 ? (
                  <span className="impact-empty">None</span>
                ) : (
                  impact.upstream.map((node, i) => (
                    <span key={node.id}>
                      {i > 0 ? ', ' : ''}
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => onSelectService(node.id)}
                      >
                        {node.name}
                      </button>
                      {(node.status === 'stale' || node.openIncidentCount > 0) && (
                        <span className="dep-inline-clue">
                          {' '}
                          ({describeUpstreamClue(node.status, node.openIncidentCount)})
                        </span>
                      )}
                    </span>
                  ))
                )}
              </dd>
            </div>
            <div>
              <dt>Affected downstream</dt>
              <dd>
                {impact.downstream.length === 0 ? (
                  <span className="impact-empty">None</span>
                ) : (
                  impact.downstream.map((node, i) => (
                    <span key={node.id}>
                      {i > 0 ? ', ' : ''}
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => onSelectService(node.id)}
                      >
                        {node.name}
                      </button>
                    </span>
                  ))
                )}
              </dd>
            </div>
          </dl>
        </section>
      )}
    </>
  );
}
