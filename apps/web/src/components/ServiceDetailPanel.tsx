import {
  formatServerTimestamp,
  toServerTimestamp,
  type IncidentResponse,
  type MeasurementResponse,
  type ServiceDetailResponse,
  type ServiceStatus,
} from '@pulseboard/shared';
import { useEffect, useState, type FormEvent } from 'react';

import { describeApiError, type ApiClient } from '../api/client.js';
import { StatusBadge } from './StatusBadge.js';

export interface ServiceDetailPanelProps {
  readonly client: ApiClient;
  readonly serviceId: string | null;
  readonly refreshToken: number;
  readonly onStatusObserved: (serviceId: string, status: ServiceStatus) => void;
  readonly onHeartbeatSent: () => void;
}

type DetailState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly detail: ServiceDetailResponse }
  | { readonly kind: 'error'; readonly message: string };

type MeasurementsState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | {
      readonly kind: 'ready';
      readonly items: readonly MeasurementResponse[];
      readonly nextCursor: string | undefined;
    }
  | { readonly kind: 'error'; readonly message: string };

type ServiceIncidentsState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly items: readonly IncidentResponse[] }
  | { readonly kind: 'error'; readonly message: string };

const MEASUREMENTS_PAGE_SIZE = 25;

export function ServiceDetailPanel({
  client,
  serviceId,
  refreshToken,
  onStatusObserved,
  onHeartbeatSent,
}: ServiceDetailPanelProps) {
  const [detailState, setDetailState] = useState<DetailState>({ kind: 'idle' });
  const [measurementsState, setMeasurementsState] = useState<MeasurementsState>({ kind: 'idle' });
  const [incidentsState, setIncidentsState] = useState<ServiceIncidentsState>({ kind: 'idle' });

  const [metricInput, setMetricInput] = useState('');
  const [appliedMetric, setAppliedMetric] = useState<string | undefined>(undefined);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [sendingHeartbeat, setSendingHeartbeat] = useState(false);
  const [heartbeatFeedback, setHeartbeatFeedback] = useState<string | null>(null);

  // Reset metric filter and transient feedback when switching services.
  useEffect(() => {
    setMetricInput('');
    setAppliedMetric(undefined);
    setLoadMoreError(null);
    setHeartbeatFeedback(null);
  }, [serviceId]);

  // Fetch service detail and service-scoped incidents.
  useEffect(() => {
    if (serviceId === null) {
      setDetailState({ kind: 'idle' });
      setIncidentsState({ kind: 'idle' });
      return;
    }

    const controller = new AbortController();
    let active = true;
    setDetailState({ kind: 'loading' });
    setIncidentsState({ kind: 'loading' });

    const loadDetail = async (): Promise<void> => {
      try {
        const detail = await client.getServiceDetail(serviceId, controller.signal);
        if (!active) return;
        setDetailState({ kind: 'ready', detail });
        onStatusObserved(serviceId, detail.status);
      } catch (error) {
        if (!active || controller.signal.aborted) return;
        setDetailState({ kind: 'error', message: describeApiError(error) });
      }
    };

    const loadIncidents = async (): Promise<void> => {
      try {
        const result = await client.listIncidents(
          { serviceId, limit: 20 },
          controller.signal,
        );
        if (!active) return;
        setIncidentsState({ kind: 'ready', items: result.incidents });
      } catch (error) {
        if (!active || controller.signal.aborted) return;
        setIncidentsState({ kind: 'error', message: describeApiError(error) });
      }
    };

    void loadDetail();
    void loadIncidents();

    return () => {
      active = false;
      controller.abort();
    };
  }, [client, serviceId, refreshToken, onStatusObserved]);

  // Fetch measurements for the selected service + metric filter.
  useEffect(() => {
    if (serviceId === null) {
      setMeasurementsState({ kind: 'idle' });
      return;
    }

    const controller = new AbortController();
    let active = true;
    setMeasurementsState({ kind: 'loading' });
    setLoadMoreError(null);

    const loadMeasurements = async (): Promise<void> => {
      try {
        const result = await client.listMeasurements(
          serviceId,
          appliedMetric !== undefined
            ? { metric: appliedMetric, limit: MEASUREMENTS_PAGE_SIZE }
            : { limit: MEASUREMENTS_PAGE_SIZE },
          controller.signal,
        );
        if (!active) return;
        setMeasurementsState({
          kind: 'ready',
          items: result.measurements,
          nextCursor: result.nextCursor,
        });
      } catch (error) {
        if (!active || controller.signal.aborted) return;
        setMeasurementsState({ kind: 'error', message: describeApiError(error) });
      }
    };

    void loadMeasurements();

    return () => {
      active = false;
      controller.abort();
    };
  }, [client, serviceId, appliedMetric, refreshToken]);

  const handleLoadMoreMeasurements = async (): Promise<void> => {
    if (
      serviceId === null ||
      measurementsState.kind !== 'ready' ||
      measurementsState.nextCursor === undefined ||
      loadingMore
    ) {
      return;
    }

    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      const nextPage = await client.listMeasurements(serviceId, {
        ...(appliedMetric !== undefined ? { metric: appliedMetric } : {}),
        limit: MEASUREMENTS_PAGE_SIZE,
        cursor: measurementsState.nextCursor,
      });
      setMeasurementsState((prev) => {
        if (prev.kind !== 'ready') return prev;
        return {
          kind: 'ready',
          items: [...prev.items, ...nextPage.measurements],
          nextCursor: nextPage.nextCursor,
        };
      });
    } catch (error) {
      setLoadMoreError(describeApiError(error));
    } finally {
      setLoadingMore(false);
    }
  };

  const handleApplyMetricFilter = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const trimmed = metricInput.trim();
    setAppliedMetric(trimmed.length > 0 ? trimmed : undefined);
  };

  const handleSendHeartbeat = async (): Promise<void> => {
    if (serviceId === null || sendingHeartbeat) return;
    setSendingHeartbeat(true);
    setHeartbeatFeedback(null);
    try {
      const result = await client.sendHeartbeat(serviceId, {});
      onStatusObserved(serviceId, result.status);
      setHeartbeatFeedback(
        `Heartbeat recorded at ${formatServerTimestamp(result.receivedAt)}.`,
      );
      onHeartbeatSent();
    } catch (error) {
      setHeartbeatFeedback(describeApiError(error));
    } finally {
      setSendingHeartbeat(false);
    }
  };

  if (serviceId === null) {
    return (
      <section className="panel detail-panel" aria-labelledby="detail-heading">
        <h2 id="detail-heading">Service detail</h2>
        <div className="empty-state">
          <p>Select a service from the list to inspect its heartbeat status, telemetry, and incidents.</p>
        </div>
      </section>
    );
  }

  return (
    <section className="panel detail-panel" aria-labelledby="detail-heading">
      {detailState.kind === 'loading' && (
        <>
          <h2 id="detail-heading">Service detail</h2>
          <p className="state-message">Loading service detail…</p>
        </>
      )}

      {detailState.kind === 'error' && (
        <>
          <h2 id="detail-heading">Service detail</h2>
          <p role="alert" className="state-message">
            {detailState.message}
          </p>
        </>
      )}

      {detailState.kind === 'ready' && (
        <>
          <div className="panel-header">
            <div>
              <div className="detail-title-row">
                <h2 id="detail-heading">{detailState.detail.service.name}</h2>
                <StatusBadge status={detailState.detail.status} />
              </div>
              {detailState.detail.service.description !== undefined &&
                detailState.detail.service.description.length > 0 && (
                  <p className="panel-subtitle">{detailState.detail.service.description}</p>
                )}
            </div>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={sendingHeartbeat}
              onClick={() => void handleSendHeartbeat()}
            >
              {sendingHeartbeat ? 'Sending…' : 'Send heartbeat'}
            </button>
          </div>

          {heartbeatFeedback !== null && (
            <p className="feedback-note" role="status">
              {heartbeatFeedback}
            </p>
          )}

          <dl className="meta-grid">
            <div>
              <dt>Service ID</dt>
              <dd className="mono-id">{detailState.detail.service.id}</dd>
            </div>
            <div>
              <dt>Registered</dt>
              <dd className="tabular">{formatServerTimestamp(detailState.detail.service.createdAt)}</dd>
            </div>
            <div>
              <dt>Latest heartbeat</dt>
              <dd className="tabular">
                {detailState.detail.latestHeartbeat !== undefined
                  ? formatServerTimestamp(detailState.detail.latestHeartbeat.receivedAt)
                  : 'No heartbeat recorded'}
              </dd>
            </div>
          </dl>
        </>
      )}

      <div className="sub-section">
        <div className="sub-section-header">
          <h3>Recent telemetry</h3>
          <form className="inline-filter-form" onSubmit={handleApplyMetricFilter}>
            <label htmlFor="metric-filter-input" className="sr-only">
              Filter by metric name
            </label>
            <input
              id="metric-filter-input"
              type="text"
              value={metricInput}
              onChange={(e) => setMetricInput(e.target.value)}
              placeholder="Filter metric (e.g. latency_ms)"
            />
            <button type="submit" className="btn btn-secondary">
              Apply
            </button>
            {appliedMetric !== undefined && (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setMetricInput('');
                  setAppliedMetric(undefined);
                }}
              >
                Clear
              </button>
            )}
          </form>
        </div>

        {measurementsState.kind === 'loading' && (
          <p className="state-message">Loading measurements…</p>
        )}

        {measurementsState.kind === 'error' && (
          <p role="alert" className="state-message">
            {measurementsState.message}
          </p>
        )}

        {measurementsState.kind === 'ready' && measurementsState.items.length === 0 && (
          <p className="empty-inline">
            {appliedMetric !== undefined
              ? `No measurements recorded for metric "${appliedMetric}".`
              : 'No telemetry measurements recorded for this service yet.'}
          </p>
        )}

        {measurementsState.kind === 'ready' && measurementsState.items.length > 0 && (
          <>
            <div className="table-well">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Metric</th>
                    <th scope="col" className="num-col">
                      Value
                    </th>
                    <th scope="col">Event time</th>
                    <th scope="col">Received</th>
                  </tr>
                </thead>
                <tbody>
                  {measurementsState.items.map((item) => (
                    <tr key={item.id}>
                      <td className="mono-cell">{item.metric}</td>
                      <td className="num-col tabular">{item.value}</td>
                      <td className="tabular">{formatServerTimestamp(item.eventTimestamp)}</td>
                      <td className="tabular">{formatServerTimestamp(item.receivedAt)}</td>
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

            {measurementsState.nextCursor !== undefined && (
              <div className="pagination-row">
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={loadingMore}
                  onClick={() => void handleLoadMoreMeasurements()}
                >
                  {loadingMore ? 'Loading more…' : 'Load more measurements'}
                </button>
              </div>
            )}
          </>
        )}
      </div>

      <div className="sub-section">
        <h3>Service incidents</h3>
        {incidentsState.kind === 'loading' && <p className="state-message">Loading incidents…</p>}
        {incidentsState.kind === 'error' && (
          <p role="alert" className="state-message">
            {incidentsState.message}
          </p>
        )}
        {incidentsState.kind === 'ready' && incidentsState.items.length === 0 && (
          <p className="empty-inline">No incidents recorded for this service.</p>
        )}
        {incidentsState.kind === 'ready' && incidentsState.items.length > 0 && (
          <div className="table-well">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Status</th>
                  <th scope="col">Type</th>
                  <th scope="col">Opened</th>
                  <th scope="col">Resolved</th>
                </tr>
              </thead>
              <tbody>
                {incidentsState.items.map((incident) => (
                  <tr key={incident.id}>
                    <td>
                      <StatusBadge status={incident.status} />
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
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
