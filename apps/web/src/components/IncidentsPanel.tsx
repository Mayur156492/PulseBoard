import {
  formatServerTimestamp,
  toServerTimestamp,
  type IncidentResponse,
  type IncidentStatus,
} from '@pulseboard/shared';
import { useEffect, useState } from 'react';

import { describeApiError, type ApiClient } from '../api/client.js';
import { IncidentDetailCard } from './IncidentDetailCard.js';
import { StatusBadge } from './StatusBadge.js';

export type IncidentFilter = 'all' | IncidentStatus;

export interface IncidentsPanelProps {
  readonly client: ApiClient;
  readonly refreshToken: number;
  readonly serviceNameById: Readonly<Record<string, string>>;
  readonly onInspectService: (serviceId: string) => void;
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

export function IncidentsPanel({
  client,
  refreshToken,
  serviceNameById,
  onInspectService,
}: IncidentsPanelProps) {
  const [filter, setFilter] = useState<IncidentFilter>('all');
  const [selectedIncidentId, setSelectedIncidentId] = useState<string | null>(null);
  const [state, setState] = useState<IncidentsState>({ kind: 'loading' });
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setState({ kind: 'loading' });
    setLoadMoreError(null);

    const load = async (): Promise<void> => {
      try {
        const result = await client.listIncidents(
          filter === 'all'
            ? { limit: INCIDENTS_PAGE_SIZE }
            : { status: filter, limit: INCIDENTS_PAGE_SIZE },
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
  }, [client, filter, refreshToken]);

  const handleLoadMore = async (): Promise<void> => {
    if (state.kind !== 'ready' || state.nextCursor === undefined || loadingMore) {
      return;
    }

    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      const nextPage = await client.listIncidents({
        ...(filter === 'all' ? {} : { status: filter }),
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
          <p className="panel-subtitle">
            Deterministic stale-service incidents tracked by the backend detector.
          </p>
        </div>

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
      </div>

      {selectedIncidentId !== null && (
        <IncidentDetailCard
          client={client}
          incidentId={selectedIncidentId}
          serviceNameById={serviceNameById}
          refreshToken={refreshToken}
          onInspectService={onInspectService}
          onClose={() => setSelectedIncidentId(null)}
        />
      )}

      {state.kind === 'loading' && <p className="state-message">Loading incidents…</p>}

      {state.kind === 'error' && (
        <p role="alert" className="state-message">
          {state.message}
        </p>
      )}

      {state.kind === 'ready' && state.items.length === 0 && (
        <div className="empty-state">
          <p>
            {filter === 'all'
              ? 'No incidents recorded.'
              : `No ${filter} incidents right now.`}
          </p>
        </div>
      )}

      {state.kind === 'ready' && state.items.length > 0 && (
        <>
          <div className="table-well">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Status</th>
                  <th scope="col">Service</th>
                  <th scope="col">Type</th>
                  <th scope="col">Opened</th>
                  <th scope="col">Resolved</th>
                  <th scope="col">Incident ID</th>
                </tr>
              </thead>
              <tbody>
                {state.items.map((incident) => (
                  <tr key={incident.id}>
                    <td>
                      <StatusBadge status={incident.status} />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => onInspectService(incident.serviceId)}
                      >
                        {serviceNameById[incident.serviceId] ?? incident.serviceId}
                      </button>
                    </td>
                    <td className="mono-cell">{incident.incidentType}</td>
                    <td className="tabular">
                      {formatServerTimestamp(toServerTimestamp(incident.openedAt))}
                    </td>
                    <td className="tabular">
                      {incident.resolvedAt !== null
                        ? formatServerTimestamp(toServerTimestamp(incident.resolvedAt))
                        : '—'}
                    </td>
                    <td className="mono-id">
                      <button
                        type="button"
                        className="link-button mono-id"
                        onClick={() => setSelectedIncidentId(incident.id)}
                      >
                        {incident.id}
                      </button>
                    </td>
                  </tr>
                ))}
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
