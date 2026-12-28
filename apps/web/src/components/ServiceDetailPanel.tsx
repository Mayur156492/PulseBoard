import {
  formatServerTimestamp,
  toServerTimestamp,
  type IncidentResponse,
  type MeasurementResponse,
  type MetricAggregate,
  type MetricRuleOperator,
  type MetricRuleResponse,
  type ServiceDetailResponse,
  type ServiceImpactResponse,
  type ServiceStatus,
} from '@pulseboard/shared';
import { useEffect, useState, type FormEvent } from 'react';

import { describeApiError, type ApiClient } from '../api/client.js';
import { apiBaseUrl } from '../config.js';
import { MetricChart } from './MetricChart.js';
import { StatusBadge } from './StatusBadge.js';

export interface ServiceDetailPanelProps {
  readonly client: ApiClient;
  readonly serviceId: string | null;
  readonly refreshToken: number;
  readonly onStatusObserved: (serviceId: string, status: ServiceStatus) => void;
  readonly onHeartbeatSent: () => void;
  readonly onSelectService?: (serviceId: string) => void;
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

type SummaryState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly metrics: readonly MetricAggregate[] }
  | { readonly kind: 'error'; readonly message: string };

type RulesState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly rules: readonly MetricRuleResponse[] }
  | { readonly kind: 'error'; readonly message: string };

type ImpactState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly impact: ServiceImpactResponse }
  | { readonly kind: 'error'; readonly message: string };

const MEASUREMENTS_PAGE_SIZE = 25;
const SUMMARY_WINDOWS = [
  { label: '5m', ms: 300_000 },
  { label: '15m', ms: 900_000 },
  { label: '1h', ms: 3_600_000 },
] as const;

const OPERATOR_SYMBOLS: Record<MetricRuleOperator, string> = {
  gt: '>',
  gte: '>=',
  lt: '<',
  lte: '<=',
};

const OPERATOR_PHRASES: Record<MetricRuleOperator, string> = {
  gt: 'above',
  gte: 'at or above',
  lt: 'below',
  lte: 'at or below',
};

function formatWindowPhrase(windowMs: number): string {
  if (windowMs % 3_600_000 === 0) {
    const hours = windowMs / 3_600_000;
    return hours === 1 ? '1 hour' : `${String(hours)} hours`;
  }
  if (windowMs % 60_000 === 0) {
    const mins = windowMs / 60_000;
    return mins === 1 ? '1 minute' : `${String(mins)} minutes`;
  }
  const secs = Math.round(windowMs / 1000);
  return secs === 1 ? '1 second' : `${String(secs)} seconds`;
}

function describeRulePlainEnglish(
  metric: string,
  operator: MetricRuleOperator,
  threshold: number,
  windowMs: number,
  minSamples: number,
): string {
  const sampleText =
    minSamples === 1 ? 'at least 1 sample' : `at least ${String(minSamples)} samples`;
  return `Average ${metric} ${OPERATOR_PHRASES[operator]} ${String(threshold)} over ${formatWindowPhrase(windowMs)}, with ${sampleText}.`;
}

export function ServiceDetailPanel({
  client,
  serviceId,
  refreshToken,
  onStatusObserved,
  onHeartbeatSent,
  onSelectService,
}: ServiceDetailPanelProps) {
  const [detailState, setDetailState] = useState<DetailState>({ kind: 'idle' });
  const [measurementsState, setMeasurementsState] = useState<MeasurementsState>({ kind: 'idle' });
  const [incidentsState, setIncidentsState] = useState<ServiceIncidentsState>({ kind: 'idle' });
  const [summaryState, setSummaryState] = useState<SummaryState>({ kind: 'idle' });
  const [rulesState, setRulesState] = useState<RulesState>({ kind: 'idle' });
  const [impactState, setImpactState] = useState<ImpactState>({ kind: 'idle' });
  const [summaryWindowMs, setSummaryWindowMs] = useState<number>(300_000);
  const [ruleFormOpen, setRuleFormOpen] = useState(false);
  const [ruleMetric, setRuleMetric] = useState('');
  const [ruleOperator, setRuleOperator] = useState<MetricRuleOperator>('gt');
  const [ruleThreshold, setRuleThreshold] = useState('');
  const [ruleMinSamples, setRuleMinSamples] = useState('1');
  const [ruleSubmitting, setRuleSubmitting] = useState(false);
  const [ruleFormError, setRuleFormError] = useState<string | null>(null);

  const [metricInput, setMetricInput] = useState('');
  const [appliedMetric, setAppliedMetric] = useState<string | undefined>(undefined);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [sendingHeartbeat, setSendingHeartbeat] = useState(false);
  const [heartbeatFeedback, setHeartbeatFeedback] = useState<string | null>(null);
  const [copiedCommand, setCopiedCommand] = useState(false);

  // Reset metric filter and transient feedback when switching services.
  useEffect(() => {
    setMetricInput('');
    setAppliedMetric(undefined);
    setLoadMoreError(null);
    setHeartbeatFeedback(null);
    setCopiedCommand(false);
    setRuleFormOpen(false);
    setRuleFormError(null);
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

  // Fetch metric rollups for the selected service + window.
  useEffect(() => {
    if (serviceId === null) {
      setSummaryState({ kind: 'idle' });
      return;
    }

    const controller = new AbortController();
    let active = true;
    setSummaryState({ kind: 'loading' });

    const loadSummary = async (): Promise<void> => {
      try {
        const result = await client.getMetricSummary(
          serviceId,
          { windowMs: summaryWindowMs },
          controller.signal,
        );
        if (!active) return;
        setSummaryState({ kind: 'ready', metrics: result.metrics });
      } catch (error) {
        if (!active || controller.signal.aborted) return;
        setSummaryState({ kind: 'error', message: describeApiError(error) });
      }
    };

    void loadSummary();

    return () => {
      active = false;
      controller.abort();
    };
  }, [client, serviceId, summaryWindowMs, refreshToken]);

  // Fetch threshold rules for the selected service.
  useEffect(() => {
    if (serviceId === null) {
      setRulesState({ kind: 'idle' });
      return;
    }

    const controller = new AbortController();
    let active = true;
    setRulesState({ kind: 'loading' });

    const loadRules = async (): Promise<void> => {
      try {
        const result = await client.listMetricRules(serviceId, controller.signal);
        if (!active) return;
        setRulesState({ kind: 'ready', rules: result.rules });
      } catch (error) {
        if (!active || controller.signal.aborted) return;
        setRulesState({ kind: 'error', message: describeApiError(error) });
      }
    };

    void loadRules();

    return () => {
      active = false;
      controller.abort();
    };
  }, [client, serviceId, refreshToken]);

  // Fetch upstream/downstream dependency impact for the selected service.
  useEffect(() => {
    if (serviceId === null) {
      setImpactState({ kind: 'idle' });
      return;
    }

    const controller = new AbortController();
    let active = true;
    setImpactState({ kind: 'loading' });

    const loadImpact = async (): Promise<void> => {
      try {
        const impact = await client.getServiceImpact(serviceId, controller.signal);
        if (!active) return;
        setImpactState({ kind: 'ready', impact });
      } catch (error) {
        if (!active || controller.signal.aborted) return;
        setImpactState({ kind: 'error', message: describeApiError(error) });
      }
    };

    void loadImpact();

    return () => {
      active = false;
      controller.abort();
    };
  }, [client, serviceId, refreshToken]);

  const handleCreateRule = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (serviceId === null) return;
    const metric = ruleMetric.trim();
    const threshold = Number(ruleThreshold);
    const minSamples = Number(ruleMinSamples);
    if (metric.length === 0) {
      setRuleFormError('Enter a metric name.');
      return;
    }
    if (ruleThreshold.trim().length === 0 || !Number.isFinite(threshold)) {
      setRuleFormError('Enter a finite numeric threshold.');
      return;
    }
    if (!Number.isInteger(minSamples) || minSamples < 1) {
      setRuleFormError('Min samples must be a positive integer.');
      return;
    }

    setRuleSubmitting(true);
    setRuleFormError(null);
    try {
      const created = await client.createMetricRule(serviceId, {
        metric,
        operator: ruleOperator,
        threshold,
        windowMs: summaryWindowMs,
        minSamples,
      });
      setRulesState((prev) => {
        if (prev.kind !== 'ready') return { kind: 'ready', rules: [created] };
        const filtered = prev.rules.filter((r) => r.id !== created.id);
        return { kind: 'ready', rules: [...filtered, created] };
      });
      setRuleMetric('');
      setRuleThreshold('');
      setRuleMinSamples('1');
      setRuleFormOpen(false);
    } catch (error) {
      setRuleFormError(describeApiError(error));
    } finally {
      setRuleSubmitting(false);
    }
  };

  const handleDeleteRule = async (ruleId: string): Promise<void> => {
    if (serviceId === null) return;
    try {
      await client.deleteMetricRule(serviceId, ruleId);
      setRulesState((prev) => {
        if (prev.kind !== 'ready') return prev;
        return { kind: 'ready', rules: prev.rules.filter((r) => r.id !== ruleId) };
      });
    } catch (error) {
      setRuleFormError(describeApiError(error));
    }
  };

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

  const observedMetrics = (() => {
    const names = new Set<string>();
    if (summaryState.kind === 'ready') {
      for (const m of summaryState.metrics) names.add(m.metric);
    }
    if (measurementsState.kind === 'ready') {
      for (const m of measurementsState.items) names.add(m.metric);
    }
    return [...names].sort();
  })();

  const trimmedRuleMetric = ruleMetric.trim();
  const isUnseenRuleMetric =
    trimmedRuleMetric.length > 0 && !observedMetrics.includes(trimmedRuleMetric);
  const parsedThresholdPreview = Number(ruleThreshold);
  const parsedMinSamplesPreview = Number(ruleMinSamples);
  const plainEnglishPreview =
    trimmedRuleMetric.length > 0 &&
    ruleThreshold.trim().length > 0 &&
    Number.isFinite(parsedThresholdPreview) &&
    Number.isInteger(parsedMinSamplesPreview) &&
    parsedMinSamplesPreview >= 1
      ? describeRulePlainEnglish(
          trimmedRuleMetric,
          ruleOperator,
          parsedThresholdPreview,
          summaryWindowMs,
          parsedMinSamplesPreview,
        )
      : null;

  const handleOpenRuleFromChart = (metric: string): void => {
    setRuleMetric(metric);
    setRuleFormError(null);
    setRuleFormOpen(true);
  };

  const handleCopySetupCommand = async (targetServiceId: string): Promise<void> => {
    const cmd = `curl -X POST ${apiBaseUrl}/services/${targetServiceId}/heartbeats -H "Content-Type: application/json" -d "{}"`;
    try {
      await navigator.clipboard?.writeText(cmd);
      setCopiedCommand(true);
    } catch {
      setCopiedCommand(false);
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

          {detailState.detail.status === 'unknown' && (
            <div className="setup-card" role="region" aria-label="Service setup">
              <div className="setup-card-header">
                <div>
                  <strong>Waiting for first heartbeat</strong>
                  <p className="panel-subtitle">
                    Send a heartbeat from your service (or click Send heartbeat above) to activate
                    staleness monitoring, then stream numeric measurements.
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-compact"
                  onClick={() => void handleCopySetupCommand(detailState.detail.service.id)}
                >
                  {copiedCommand ? 'Copied command' : 'Copy setup command'}
                </button>
              </div>
              <pre className="setup-code">
                <code>{`curl -X POST ${apiBaseUrl}/services/${detailState.detail.service.id}/heartbeats -H "Content-Type: application/json" -d "{}"`}</code>
              </pre>
            </div>
          )}

          {detailState.detail.status !== 'unknown' &&
            measurementsState.kind === 'ready' &&
            measurementsState.items.length > 0 && (
              <p className="telemetry-confirmed">
                Telemetry active — receiving live measurements ({measurementsState.items.length}{' '}
                recent {measurementsState.items.length === 1 ? 'sample' : 'samples'} loaded).
              </p>
            )}

          {impactState.kind === 'ready' && impactState.impact.affectedUpstream.length > 0 && (
            <div className="root-cause-banner" role="status">
              <strong>Potential upstream cause:</strong>{' '}
              {impactState.impact.affectedUpstream.map((node, index) => (
                <span key={node.id}>
                  {index > 0 ? ', ' : ''}
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => onSelectService?.(node.id)}
                  >
                    {node.name}
                  </button>{' '}
                  ({node.status}
                  {node.openIncidentCount > 0
                    ? `, ${String(node.openIncidentCount)} open incident${node.openIncidentCount === 1 ? '' : 's'}`
                    : ''}
                  )
                </span>
              ))}
            </div>
          )}

          {impactState.kind === 'ready' &&
            (impactState.impact.upstream.length > 0 || impactState.impact.downstream.length > 0) && (
              <div className="impact-strip">
                <div>
                  <span className="impact-label">Depends on:</span>{' '}
                  {impactState.impact.upstream.length === 0 ? (
                    <span className="impact-empty">None</span>
                  ) : (
                    impactState.impact.upstream.map((node, i) => (
                      <span key={node.id}>
                        {i > 0 ? ', ' : ''}
                        <button
                          type="button"
                          className="link-button"
                          onClick={() => onSelectService?.(node.id)}
                        >
                          {node.name}
                        </button>
                      </span>
                    ))
                  )}
                </div>
                <div>
                  <span className="impact-label">Downstream impact:</span>{' '}
                  {impactState.impact.downstream.length === 0 ? (
                    <span className="impact-empty">None</span>
                  ) : (
                    impactState.impact.downstream.map((node, i) => (
                      <span key={node.id}>
                        {i > 0 ? ', ' : ''}
                        <button
                          type="button"
                          className="link-button"
                          onClick={() => onSelectService?.(node.id)}
                        >
                          {node.name}
                        </button>
                      </span>
                    ))
                  )}
                </div>
              </div>
            )}
        </>
      )}

      <div className="sub-section">
        <div className="sub-section-header">
          <h3>Metric rollups</h3>
          <div className="filter-group" role="group" aria-label="Aggregation window">
            {SUMMARY_WINDOWS.map((win) => (
              <button
                key={win.ms}
                type="button"
                className="btn btn-filter"
                aria-pressed={summaryWindowMs === win.ms}
                onClick={() => setSummaryWindowMs(win.ms)}
              >
                {win.label}
              </button>
            ))}
          </div>
        </div>

        {summaryState.kind === 'loading' && <p className="state-message">Loading rollups…</p>}
        {summaryState.kind === 'error' && (
          <p role="alert" className="state-message">
            {summaryState.message}
          </p>
        )}
        {summaryState.kind === 'ready' && summaryState.metrics.length === 0 && (
          <p className="empty-inline">No measurements in the selected aggregation window.</p>
        )}
        {summaryState.kind === 'ready' && summaryState.metrics.length > 0 && (
          <div className="table-well">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Metric</th>
                  <th scope="col" className="num-col">
                    Samples
                  </th>
                  <th scope="col" className="num-col">
                    Avg
                  </th>
                  <th scope="col" className="num-col">
                    Min
                  </th>
                  <th scope="col" className="num-col">
                    Max
                  </th>
                  <th scope="col" className="num-col">
                    p95
                  </th>
                  <th scope="col" className="num-col">
                    Latest
                  </th>
                </tr>
              </thead>
              <tbody>
                {summaryState.metrics.map((m) => (
                  <tr key={m.metric}>
                    <td className="mono-cell">{m.metric}</td>
                    <td className="num-col tabular">{m.count}</td>
                    <td className="num-col tabular">{m.avg}</td>
                    <td className="num-col tabular">{m.min}</td>
                    <td className="num-col tabular">{m.max}</td>
                    <td className="num-col tabular">{m.p95}</td>
                    <td className="num-col tabular">{m.latestValue}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="sub-section">
        <div className="sub-section-header">
          <h3>Threshold rules</h3>
          <button
            type="button"
            className="btn btn-secondary"
            aria-expanded={ruleFormOpen}
            onClick={() => {
              setRuleFormOpen((open) => !open);
              setRuleFormError(null);
            }}
          >
            {ruleFormOpen ? 'Cancel' : 'Add rule'}
          </button>
        </div>

        {ruleFormOpen && (
          <form className="register-form" onSubmit={(e) => void handleCreateRule(e)} noValidate>
            <div className="rule-form-grid">
              <div className="form-field">
                <label htmlFor="rule-metric-input">Metric</label>
                <input
                  id="rule-metric-input"
                  type="text"
                  list="observed-metrics-list"
                  value={ruleMetric}
                  onChange={(e) => setRuleMetric(e.target.value)}
                  placeholder={observedMetrics[0] ?? 'latency_ms'}
                />
                {observedMetrics.length > 0 && (
                  <datalist id="observed-metrics-list">
                    {observedMetrics.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                )}
              </div>
              <div className="form-field">
                <label htmlFor="rule-operator-select">Condition</label>
                <select
                  id="rule-operator-select"
                  value={ruleOperator}
                  onChange={(e) => setRuleOperator(e.target.value as MetricRuleOperator)}
                >
                  <option value="gt">&gt; greater than</option>
                  <option value="gte">&gt;= at least</option>
                  <option value="lt">&lt; less than</option>
                  <option value="lte">&lt;= at most</option>
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="rule-threshold-input">Threshold</label>
                <input
                  id="rule-threshold-input"
                  type="number"
                  step="any"
                  value={ruleThreshold}
                  onChange={(e) => setRuleThreshold(e.target.value)}
                  placeholder="250"
                />
              </div>
              <div className="form-field">
                <label htmlFor="rule-min-samples-input">Min samples</label>
                <input
                  id="rule-min-samples-input"
                  type="number"
                  min={1}
                  step={1}
                  value={ruleMinSamples}
                  onChange={(e) => setRuleMinSamples(e.target.value)}
                />
              </div>
            </div>

            {observedMetrics.length > 0 && (
              <div className="metric-suggestions">
                <span className="suggestion-label">Observed metrics:</span>
                {observedMetrics.map((m) => (
                  <button
                    key={m}
                    type="button"
                    className="btn btn-filter"
                    aria-pressed={trimmedRuleMetric === m}
                    onClick={() => setRuleMetric(m)}
                  >
                    {m}
                  </button>
                ))}
              </div>
            )}

            {isUnseenRuleMetric && (
              <p className="rule-warning" role="status">
                &ldquo;{trimmedRuleMetric}&rdquo; has not been seen in recent telemetry for this
                service. Check spelling so the rule matches incoming measurements.
              </p>
            )}

            {plainEnglishPreview !== null && (
              <p className="rule-preview">
                <strong>Effective rule:</strong> {plainEnglishPreview}
              </p>
            )}

            {ruleFormError !== null && (
              <p role="alert" className="form-error">
                {ruleFormError}
              </p>
            )}
            <div className="form-actions">
              <button type="submit" className="btn btn-primary" disabled={ruleSubmitting}>
                {ruleSubmitting ? 'Saving…' : 'Save rule'}
              </button>
            </div>
          </form>
        )}

        {rulesState.kind === 'loading' && <p className="state-message">Loading rules…</p>}
        {rulesState.kind === 'error' && (
          <p role="alert" className="state-message">
            {rulesState.message}
          </p>
        )}
        {rulesState.kind === 'ready' && rulesState.rules.length === 0 && (
          <p className="empty-inline">No threshold rules configured for this service.</p>
        )}
        {rulesState.kind === 'ready' && rulesState.rules.length > 0 && (
          <div className="table-well">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Metric</th>
                  <th scope="col">Condition</th>
                  <th scope="col" className="num-col">
                    Window
                  </th>
                  <th scope="col" className="num-col">
                    Min samples
                  </th>
                  <th scope="col" className="num-col">
                    Action
                  </th>
                </tr>
              </thead>
              <tbody>
                {rulesState.rules.map((rule) => {
                  const hasObservedData = observedMetrics.includes(rule.metric);
                  return (
                    <tr key={rule.id}>
                      <td>
                        <div className="mono-cell">{rule.metric}</div>
                        <div className="rule-plain-desc">
                          {describeRulePlainEnglish(
                            rule.metric,
                            rule.operator,
                            rule.threshold,
                            rule.windowMs,
                            rule.minSamples,
                          )}
                        </div>
                        {observedMetrics.length > 0 && !hasObservedData && (
                          <div className="rule-unmatched-note">No matching telemetry observed</div>
                        )}
                      </td>
                      <td className="mono-cell tabular">
                        avg {OPERATOR_SYMBOLS[rule.operator]} {rule.threshold}
                      </td>
                      <td className="num-col tabular">{Math.round(rule.windowMs / 1000)}s</td>
                      <td className="num-col tabular">{rule.minSamples}</td>
                      <td className="num-col">
                        <button
                          type="button"
                          className="btn btn-ghost"
                          onClick={() => void handleDeleteRule(rule.id)}
                        >
                          Delete
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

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
            <MetricChart
              measurements={measurementsState.items}
              rollupWindowMs={summaryWindowMs}
              onCreateRuleForMetric={handleOpenRuleFromChart}
            />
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
