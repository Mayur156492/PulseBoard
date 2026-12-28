import type { IncidentResponse, IncidentStatus } from '@pulseboard/shared';
import { useEffect, useMemo, useState } from 'react';

import { describeApiError, type ApiClient } from '../api/client.js';
import { formatExactUtc, formatLocalDateTime } from '../utils/format.js';
import {
  IncidentDetailCard,
  type IncidentEvidenceRequest,
} from './IncidentDetailCard.js';
import { StatusBadge } from './StatusBadge.js';

export type IncidentFilter = 'all' | IncidentStatus;
export type IncidentTimeWindow = 'all' | '15m' | '1h' | '24h';

export interface IncidentsPanelProps {
  readonly client: ApiClient;
  readonly refreshToken: number;
  readonly serviceNameById: Readonly<Record<string, string>>;
  readonly selectedIncidentId?: string | null;
  readonly onSelectIncident?: (incidentId: string | null) => void;
  readonly onInspectService: (serviceId: string) => void;
  readonly onInspectEvidence?: (target: IncidentEvidenceRequest) => void;
}

type IncidentsState =
  | { readonly kind: 'loading' }
  | {
      readonly kind: 'ready';
      readonly items: readonly IncidentResponse[];
      readonly nextCursor: string | undefined;
    }
  | { readonly kind: 'error'; readonly message: string };

const INCIDENTS_PAGE_SIZE = 25;

const TIME_WINDOW_MS: Record<Exclude<IncidentTimeWindow, 'all'>, number> = {
  '15m': 15 * 60_000,
  '1h': 60 * 60_000,
  '24h': 24 * 60 * 60_000,
};

function describeIncidentTitle(incident: IncidentResponse, serviceName: string): string {
  return incident.incidentType === 'SERVICE_STALE'
    ? `${serviceName} — Stale heartbeat`
    : `${serviceName} — Metric threshold breached`;
}

export function IncidentsPanel({
  client,
  refreshToken,
  serviceNameById,
  selectedIncidentId: controlledIncidentId,
  onSelectIncident,
  onInspectService,
  onInspectEvidence,
}: IncidentsPanelProps) {
  const [filter, setFilter] = useState<IncidentFilter>('all');
  const [serviceFilter, setServiceFilter] = useState<string>('all');
  const [timeWindow, setTimeWindow] = useState<IncidentTimeWindow>('all');
  const [uncontrolledIncidentId, setUncontrolledIncidentId] = useState<string | null>(null);
  const selectedIncidentId =
    controlledIncidentId !== undefined ? controlledIncidentId : uncontrolledIncidentId;
  const setSelectedIncidentId = (id: string | null): void => {
    if (onSelectIncident !== undefined) {
      onSelectIncident(id);
    } else {
      setUncontrolledIncidentId(id);
    }
  };
  const [state, setState] = useState<IncidentsState>({ kind: 'loading' });
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  const serviceOptions = useMemo(
    () =>
      Object.entries(serviceNameById).sort((a, b) => a[1].localeCompare(b[1])),
    [serviceNameById],
  );

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setState({ kind: 'loading' });
    setLoadMoreError(null);

    const load = async (): Promise<void> => {
      try {
        const result = await client.listIncidents(
          {
            ...(filter === 'all' ? {} : { status: filter }),
            ...(serviceFilter === 'all' ? {} : { serviceId: serviceFilter }),
            limit: INCIDENTS_PAGE_SIZE,
          },
          controller.signal,
        );
        if (!active) return;
        setState({
          kind: 'ready',
          items: result.incidents,
          nextCursor: result.nextCursor,
        });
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
  }, [client, filter, serviceFilter, refreshToken, retryNonce]);

  const visibleItems = useMemo(() => {
    if (state.kind !== 'ready') return [];
    if (timeWindow === 'all') return state.items;
    const cutoff = Date.now() - TIME_WINDOW_MS[timeWindow];
    return state.items.filter((incident) => incident.openedAt >= cutoff);
  }, [state, timeWindow]);

  // Keep selected incident detail synchronized when active filters change:
  // close the detail view when the incident falls outside the filtered list,
  // unless no filters are active (allowing deep-linked invalid/older incident IDs
  // to render their own detail or recovery path).
  const hasActiveFilter = filter !== 'all' || serviceFilter !== 'all' || timeWindow !== 'all';
  useEffect(() => {
    if (
      hasActiveFilter &&
      selectedIncidentId !== null &&
      state.kind === 'ready' &&
      !visibleItems.some((item) => item.id === selectedIncidentId)
    ) {
      setSelectedIncidentId(null);
    }
  }, [hasActiveFilter, selectedIncidentId, state.kind, visibleItems]);

  const handleLoadMore = async (): Promise<void> => {
    if (state.kind !== 'ready' || state.nextCursor === undefined || loadingMore) {
      return;
    }

    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      const nextPage = await client.listIncidents({
        ...(filter === 'all' ? {} : { status: filter }),
        ...(serviceFilter === 'all' ? {} : { serviceId: serviceFilter }),
        limit: INCIDENTS_PAGE_SIZE,
        cursor: state.nextCursor,
      });
      setState((prev) => {
        if (prev.kind !== 'ready') return prev;
        return {
          kind: 'ready',
          items: [...prev.items, ...nextPage.incidents],
          nextCursor: nextPage.nextCursor,
        };
      });
    } catch (error) {
      setLoadMoreError(describeApiError(error));
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <section className="panel incidents-panel" aria-labelledby="incidents-heading">
      <div className="panel-header">
        <div>
          <h2 id="incidents-heading">Incident history</h2>
        </div>

        <div className="incidents-toolbar">
          <div className="filter-group" role="group" aria-label="Filter incidents by status">
            {(['all', 'open', 'resolved'] as const).map((option) => (
              <button
                key={option}
                type="button"
                className="btn btn-filter"
                aria-pressed={filter === option}
                onClick={() => setFilter(option)}
              >
                {option === 'all' ? 'All' : option === 'open' ? 'Open' : 'Resolved'}
              </button>
            ))}
          </div>

          <select
            className="toolbar-select"
            aria-label="Filter incidents by service"
            value={serviceFilter}
            onChange={(e) => setServiceFilter(e.target.value)}
          >
            <option value="all">All services</option>
            {serviceOptions.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>

          <select
            className="toolbar-select"
            aria-label="Filter incidents by time"
            value={timeWindow}
            onChange={(e) => setTimeWindow(e.target.value as IncidentTimeWindow)}
          >
            <option value="all">All time</option>
            <option value="15m">Last 15 minutes</option>
            <option value="1h">Last 1 hour</option>
            <option value="24h">Last 24 hours</option>
          </select>
        </div>
      </div>

      {selectedIncidentId !== null && (
        <IncidentDetailCard
          client={client}
          incidentId={selectedIncidentId}
          serviceNameById={serviceNameById}
          refreshToken={refreshToken}
          onInspectService={onInspectService}
          {...(onInspectEvidence !== undefined ? { onInspectEvidence } : {})}
          onClose={() => setSelectedIncidentId(null)}
        />
      )}

      {state.kind === 'loading' && <p className="state-message">Loading incidents…</p>}

      {state.kind === 'error' && (
        <div role="alert" className="error-recovery-box">
          <p className="state-message">{state.message}</p>
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            onClick={() => setRetryNonce((n) => n + 1)}
          >
            Retry
          </button>
        </div>
      )}

      {state.kind === 'ready' && visibleItems.length === 0 && (
        <div className="empty-state">
          <p>
            {filter === 'all' && serviceFilter === 'all' && timeWindow === 'all'
              ? 'No incidents recorded.'
              : 'No incidents match the active filters.'}
          </p>
          {hasActiveFilter && (
            <button
              type="button"
              className="btn btn-secondary btn-compact"
              style={{ marginTop: '0.6rem' }}
              onClick={() => {
                setFilter('all');
                setServiceFilter('all');
                setTimeWindow('all');
              }}
            >
              Clear filters
            </button>
          )}
        </div>
      )}

      {state.kind === 'ready' && visibleItems.length > 0 && (
        <>
          <div className="table-well">
            <table className="data-table incidents-table">
              <thead>
                <tr>
                  <th scope="col">Status</th>
                  <th scope="col">Incident</th>
                  <th scope="col">Service</th>
                  <th scope="col">Opened</th>
                  <th scope="col">Resolved</th>
                  <th scope="col">Incident ID</th>
                </tr>
              </thead>
              <tbody>
                {visibleItems.map((incident) => {
                  const svcName = serviceNameById[incident.serviceId] ?? incident.serviceId;
                  const isSelected = incident.id === selectedIncidentId;
                  return (
                    <tr key={incident.id} data-selected={isSelected ? 'true' : undefined}>
                      <td className="inc-col-status">
                        <StatusBadge status={incident.status} />
                      </td>
                      <td className="inc-col-title">
                        <button
                          type="button"
                          className="link-button inc-title-btn"
                          onClick={() => setSelectedIncidentId(incident.id)}
                        >
                          {describeIncidentTitle(incident, svcName)}
                        </button>
                      </td>
                      <td className="inc-col-service">
                        <button
                          type="button"
                          className="link-button"
                          onClick={() => onInspectService(incident.serviceId)}
                        >
                          {svcName}
                        </button>
                      </td>
                      <td
                        className="tabular inc-col-opened"
                        title={formatExactUtc(incident.openedAt)}
                      >
                        {formatLocalDateTime(incident.openedAt)}
                      </td>
                      <td
                        className="tabular inc-col-resolved"
                        title={
                          incident.resolvedAt !== null
                            ? formatExactUtc(incident.resolvedAt)
                            : undefined
                        }
                      >
                        {incident.resolvedAt !== null
                          ? formatLocalDateTime(incident.resolvedAt)
                          : '—'}
                      </td>
                      <td className="mono-id inc-col-id">
                        <button
                          type="button"
                          className="link-button mono-id"
                          onClick={() => setSelectedIncidentId(incident.id)}
                        >
                          {incident.id}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {loadMoreError !== null && (
            <p role="alert" className="state-message">
              {loadMoreError}
            </p>
          )}

          {state.nextCursor !== undefined && (
            <div className="pagination-row">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={loadingMore}
                onClick={() => void handleLoadMore()}
              >
                {loadingMore ? 'Loading more…' : 'Load more incidents'}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
