import {
  formatServerTimestamp,
  type ChangeMarkerKind,
  type ChangeMarkerResponse,
  type IncidentResponse,
  type MeasurementResponse,
  type MetricAggregate,
  type MetricRuleOperator,
  type MetricRuleResponse,
  type ServiceDetailResponse,
  type ServiceImpactResponse,
  type ServiceMuteRecord,
  type ServiceStatus,
} from '@pulseboard/shared';
import { useEffect, useRef, useState, type FormEvent } from 'react';

import { describeApiError, type ApiClient } from '../api/client.js';
import { apiBaseUrl } from '../config.js';
import {
  describeUpstreamClue,
  formatExactUtc,
  formatLocalDateTime,
} from '../utils/format.js';
import type { IncidentEvidenceRequest } from './IncidentDetailCard.js';
import {
  formatSampleAge,
  LIVE_TELEMETRY_FRESHNESS_MS,
  MetricChart,
} from './MetricChart.js';
import { StatusBadge } from './StatusBadge.js';

export interface ServiceEvidenceTarget extends IncidentEvidenceRequest {
  readonly nonce: number;
}

export interface ServiceDetailPanelProps {
  readonly client: ApiClient;
  readonly serviceId: string | null;
  readonly refreshToken: number;
  readonly authEnabled?: boolean;
  readonly selectedMetric?: string | null;
  readonly onSelectMetric?: (metric: string | null) => void;
  readonly summaryWindowMs?: number;
  readonly onSummaryWindowChange?: (windowMs: number) => void;
  readonly evidenceTarget?: ServiceEvidenceTarget | null;
  readonly onEvidenceTargetHandled?: () => void;
  readonly onStatusObserved: (
    serviceId: string,
    status: ServiceStatus,
    lastHeartbeatAt?: number | null,
  ) => void;
  readonly onHeartbeatSent: () => void;
  readonly onSelectService?: (serviceId: string) => void;
  readonly onBackToList?: () => void;
}

export function buildHeartbeatSetupCommand(
  baseUrl: string,
  serviceId: string,
  authEnabled: boolean,
): string {
  const url = `${baseUrl}/services/${serviceId}/heartbeats`;
  if (authEnabled) {
    return `curl -X POST ${url} -H "Authorization: Bearer <SERVICE_TOKEN>" -H "Content-Type: application/json" -d "{}"`;
  }
  return `curl -X POST ${url} -H "Content-Type: application/json" -d "{}"`;
}

export function buildMeasurementSetupCommand(
  baseUrl: string,
  serviceId: string,
  authEnabled: boolean,
): string {
  const url = `${baseUrl}/services/${serviceId}/measurements`;
  if (authEnabled) {
    return `curl -X POST ${url} -H "Authorization: Bearer <SERVICE_TOKEN>" -H "Content-Type: application/json" -d '{"metric":"latency_ms","value":120}'`;
  }
  return `curl -X POST ${url} -H "Content-Type: application/json" -d '{"metric":"latency_ms","value":120}'`;
}

export function buildPowerShellMeasurementSetupCommand(
  baseUrl: string,
  serviceId: string,
  authEnabled: boolean,
): string {
  const url = `${baseUrl}/services/${serviceId}/measurements`;
  if (authEnabled) {
    return `Invoke-RestMethod -Method Post -Uri '${url}' -Headers @{ Authorization = 'Bearer <SERVICE_TOKEN>' } -ContentType 'application/json' -Body '{"metric":"latency_ms","value":120}'`;
  }
  return `Invoke-RestMethod -Method Post -Uri '${url}' -ContentType 'application/json' -Body '{"metric":"latency_ms","value":120}'`;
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
  authEnabled = false,
  selectedMetric: controlledSelectedMetric,
  onSelectMetric: onControlledSelectMetric,
  summaryWindowMs: controlledSummaryWindowMs,
  onSummaryWindowChange,
  evidenceTarget = null,
  onEvidenceTargetHandled,
  onStatusObserved,
  onHeartbeatSent,
  onSelectService,
  onBackToList,
}: ServiceDetailPanelProps) {
  const [detailState, setDetailState] = useState<DetailState>({ kind: 'idle' });
  const [measurementsState, setMeasurementsState] = useState<MeasurementsState>({ kind: 'idle' });
  const [incidentsState, setIncidentsState] = useState<ServiceIncidentsState>({ kind: 'idle' });
  const [summaryState, setSummaryState] = useState<SummaryState>({ kind: 'idle' });
  const [rulesState, setRulesState] = useState<RulesState>({ kind: 'idle' });
  const [impactState, setImpactState] = useState<ImpactState>({ kind: 'idle' });
  const [uncontrolledSummaryWindowMs, setUncontrolledSummaryWindowMs] = useState<number>(300_000);
  const summaryWindowMs = controlledSummaryWindowMs ?? uncontrolledSummaryWindowMs;
  const setSummaryWindowMs = (next: number): void => {
    if (onSummaryWindowChange !== undefined) {
      onSummaryWindowChange(next);
    } else {
      setUncontrolledSummaryWindowMs(next);
    }
  };
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [serviceLatestSampleTs, setServiceLatestSampleTs] = useState<number | null>(null);
  const [uncontrolledChartMetric, setUncontrolledChartMetric] = useState<string | null>(null);
  const selectedChartMetric =
    controlledSelectedMetric !== undefined ? controlledSelectedMetric : uncontrolledChartMetric;
  const setSelectedChartMetric = (next: string | null): void => {
    if (onControlledSelectMetric !== undefined) {
      onControlledSelectMetric(next);
    } else {
      setUncontrolledChartMetric(next);
    }
  };
  const [missingMetricNotice, setMissingMetricNotice] = useState<string | null>(null);
  const detailPanelRef = useRef<HTMLElement | null>(null);
  const heartbeatSectionRef = useRef<HTMLDivElement | null>(null);
  const metricsSectionRef = useRef<HTMLDivElement | null>(null);
  const handledEvidenceNonceRef = useRef<number | null>(null);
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
  const [copiedMeasurementCommand, setCopiedMeasurementCommand] = useState(false);
  const [copiedPowerShellCommand, setCopiedPowerShellCommand] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [activeMute, setActiveMute] = useState<ServiceMuteRecord | null>(null);
  const [muteFormOpen, setMuteFormOpen] = useState(false);
  const [muteDurationMinutes, setMuteDurationMinutes] = useState('60');
  const [muteReason, setMuteReason] = useState('');
  const [muteSubmitting, setMuteSubmitting] = useState(false);
  const [muteError, setMuteError] = useState<string | null>(null);
  const [markers, setMarkers] = useState<readonly ChangeMarkerResponse[]>([]);
  const [markerFormOpen, setMarkerFormOpen] = useState(false);
  const [markerKind, setMarkerKind] = useState<ChangeMarkerKind>('deployment');
  const [markerTitle, setMarkerTitle] = useState('');
  const [markerVersion, setMarkerVersion] = useState('');
  const [markerSubmitting, setMarkerSubmitting] = useState(false);
  const [markerError, setMarkerError] = useState<string | null>(null);
  const [rawSamplesOpen, setRawSamplesOpen] = useState(false);

  // Reset metric filter and transient feedback when switching services.
  useEffect(() => {
    setMetricInput('');
    setAppliedMetric(undefined);
    setLoadMoreError(null);
    setHeartbeatFeedback(null);
    setCopiedCommand(false);
    setCopiedMeasurementCommand(false);
    setCopiedPowerShellCommand(false);
    setServiceLatestSampleTs(null);
    if (controlledSelectedMetric === undefined) {
      setUncontrolledChartMetric(null);
    }
    setMissingMetricNotice(null);
    setRuleFormOpen(false);
    setRuleFormError(null);
    setActiveMute(null);
    setMuteFormOpen(false);
    setMuteReason('');
    setMuteError(null);
    setMarkers([]);
    setMarkerFormOpen(false);
    setMarkerTitle('');
    setMarkerVersion('');
    setMarkerError(null);
    setRawSamplesOpen(false);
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
        onStatusObserved(serviceId, detail.status, detail.latestHeartbeat?.receivedAt ?? null);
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

    const loadMute = async (): Promise<void> => {
      try {
        const result = await client.getServiceMute(serviceId, controller.signal);
        if (active) setActiveMute(result.mute);
      } catch {
        // Non-blocking; mute status defaults to unmuted.
      }
    };

    const loadMarkers = async (): Promise<void> => {
      try {
        const result = await client.listChangeMarkers(
          serviceId,
          { limit: 50 },
          controller.signal,
        );
        if (active) setMarkers(result.markers);
      } catch {
        // Non-blocking; markers default to empty list.
      }
    };

    void loadDetail();
    void loadIncidents();
    void loadMute();
    void loadMarkers();

    return () => {
      active = false;
      controller.abort();
    };
  }, [client, serviceId, refreshToken, retryNonce, onStatusObserved]);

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
        if (appliedMetric === undefined) {
          if (result.measurements.length > 0) {
            const newest = result.measurements.reduce(
              (maxTs, item) => (item.eventTimestamp > maxTs ? item.eventTimestamp : maxTs),
              result.measurements[0]!.eventTimestamp,
            );
            setServiceLatestSampleTs(newest);
          } else {
            setServiceLatestSampleTs(null);
          }
        }
      } catch (error) {
        if (!active || controller.signal.aborted) return;
        setMeasurementsState({ kind: 'error', message: describeApiError(error) });
      }
    };

    // When a metric filter is active, run the unfiltered service-wide freshness
    // probe in parallel so a failing or slow filtered request cannot stale out
    // the service banner.
    const loadServiceFreshness = async (): Promise<void> => {
      try {
        const latest = await client.listMeasurements(serviceId, { limit: 1 }, controller.signal);
        if (!active) return;
        const newest = latest.measurements[0]?.eventTimestamp ?? null;
        setServiceLatestSampleTs(newest);
      } catch {
        // Independent freshness probe failure must not mask the telemetry view.
      }
    };

    void loadMeasurements();
    if (appliedMetric !== undefined) {
      void loadServiceFreshness();
    }

    return () => {
      active = false;
      controller.abort();
    };
  }, [client, serviceId, appliedMetric, refreshToken, retryNonce]);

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

  // Update `nowMs` when fresh telemetry arrives, at the exact live-freshness
  // cutoff, and on a modest 15s interval so displayed ages continue advancing
  // even after the 60s cutoff passes.
  useEffect(() => {
    setNowMs(Date.now());
  }, [serviceLatestSampleTs, measurementsState]);

  useEffect(() => {
    const hasSamples =
      serviceLatestSampleTs !== null ||
      (measurementsState.kind === 'ready' && measurementsState.items.length > 0);
    if (!hasSamples) return;

    const intervalId = setInterval(() => {
      setNowMs(Date.now());
    }, 15_000);

    let expiryTimer: ReturnType<typeof setTimeout> | undefined;
    if (serviceLatestSampleTs !== null) {
      const msUntilExpiry = serviceLatestSampleTs + LIVE_TELEMETRY_FRESHNESS_MS - Date.now();
      if (msUntilExpiry > 0) {
        expiryTimer = setTimeout(() => {
          setNowMs(Date.now());
        }, msUntilExpiry + 25);
      }
    }

    return () => {
      clearInterval(intervalId);
      if (expiryTimer !== undefined) {
        clearTimeout(expiryTimer);
      }
    };
  }, [serviceLatestSampleTs, measurementsState]);

  // Navigate, scroll, and move keyboard focus when arriving from incident detail.
  // Handles both `ready` and `error` as terminal states so focus always lands
  // even when a request fails.
  useEffect(() => {
    if (
      evidenceTarget === null ||
      evidenceTarget.serviceId !== serviceId ||
      handledEvidenceNonceRef.current === evidenceTarget.nonce
    ) {
      return;
    }

    if (evidenceTarget.section === 'heartbeat') {
      const detailReadyForService =
        detailState.kind === 'ready' && detailState.detail.service.id === serviceId;
      const detailFailed = detailState.kind === 'error';
      if (!detailReadyForService && !detailFailed) {
        return;
      }

      handledEvidenceNonceRef.current = evidenceTarget.nonce;
      const el = detailReadyForService ? heartbeatSectionRef.current : detailPanelRef.current;
      if (el !== null) {
        if (typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ behavior: 'auto', block: 'start' });
        }
        el.focus();
      }
      onEvidenceTargetHandled?.();
      return;
    }

    if (measurementsState.kind !== 'ready' && measurementsState.kind !== 'error') {
      return;
    }

    handledEvidenceNonceRef.current = evidenceTarget.nonce;
    if (measurementsState.kind === 'ready' && evidenceTarget.metric !== undefined) {
      const hasMetric = measurementsState.items.some((m) => m.metric === evidenceTarget.metric);
      if (hasMetric) {
        setSelectedChartMetric(evidenceTarget.metric);
        setMissingMetricNotice(null);
      } else {
        setMissingMetricNotice(
          `Metric "${evidenceTarget.metric}" is not present in recent telemetry for this service; showing available telemetry instead.`,
        );
      }
    } else {
      setMissingMetricNotice(null);
    }

    const el = metricsSectionRef.current;
    if (el !== null) {
      if (typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: 'auto', block: 'start' });
      }
      el.focus();
    }
    onEvidenceTargetHandled?.();
  }, [evidenceTarget, serviceId, detailState, measurementsState, onEvidenceTargetHandled]);

  const handleCopySetupCommand = async (targetServiceId: string): Promise<void> => {
    const cmd = buildHeartbeatSetupCommand(apiBaseUrl, targetServiceId, authEnabled);
    if (
      typeof navigator === 'undefined' ||
      navigator.clipboard === undefined ||
      typeof navigator.clipboard.writeText !== 'function'
    ) {
      setCopiedCommand(false);
      return;
    }
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCommand(true);
    } catch {
      setCopiedCommand(false);
    }
  };

  const handleCopyMeasurementCommand = async (id: string): Promise<void> => {
    const cmd = buildMeasurementSetupCommand(apiBaseUrl, id, authEnabled);
    if (
      typeof navigator === 'undefined' ||
      navigator.clipboard === undefined ||
      typeof navigator.clipboard.writeText !== 'function'
    ) {
      setCopiedMeasurementCommand(false);
      return;
    }
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedMeasurementCommand(true);
    } catch {
      setCopiedMeasurementCommand(false);
    }
  };

  const handleCopyPowerShellMeasurementCommand = async (id: string): Promise<void> => {
    const cmd = buildPowerShellMeasurementSetupCommand(apiBaseUrl, id, authEnabled);
    if (
      typeof navigator === 'undefined' ||
      navigator.clipboard === undefined ||
      typeof navigator.clipboard.writeText !== 'function'
    ) {
      setCopiedPowerShellCommand(false);
      return;
    }
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedPowerShellCommand(true);
    } catch {
      setCopiedPowerShellCommand(false);
    }
  };

  const handleStartMute = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (serviceId === null || muteSubmitting) return;
    const minutes = Number(muteDurationMinutes);
    if (!Number.isFinite(minutes) || minutes <= 0) {
      setMuteError('Choose a valid mute duration.');
      return;
    }
    setMuteSubmitting(true);
    setMuteError(null);
    try {
      const mutedUntil = Date.now() + Math.round(minutes * 60_000);
      const trimmedReason = muteReason.trim();
      const result = await client.createServiceMute(serviceId, {
        mutedUntil,
        ...(trimmedReason.length > 0 ? { reason: trimmedReason } : {}),
      });
      setActiveMute(result.mute);
      setMuteFormOpen(false);
      setMuteReason('');
    } catch (error) {
      setMuteError(describeApiError(error));
    } finally {
      setMuteSubmitting(false);
    }
  };

  const handleEndMute = async (): Promise<void> => {
    if (serviceId === null || muteSubmitting) return;
    setMuteSubmitting(true);
    setMuteError(null);
    try {
      const result = await client.endServiceMute(serviceId);
      setActiveMute(result.mute);
    } catch (error) {
      setMuteError(describeApiError(error));
    } finally {
      setMuteSubmitting(false);
    }
  };

  const handleRecordMarker = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (serviceId === null || markerSubmitting) return;
    const trimmedTitle = markerTitle.trim();
    if (trimmedTitle.length === 0) {
      setMarkerError('Enter a deployment or configuration change title.');
      return;
    }
    setMarkerSubmitting(true);
    setMarkerError(null);
    try {
      const trimmedVersion = markerVersion.trim();
      const created = await client.createChangeMarker(serviceId, {
        kind: markerKind,
        title: trimmedTitle,
        ...(trimmedVersion.length > 0 ? { version: trimmedVersion } : {}),
      });
      setMarkers((prev) => [created, ...prev]);
      setMarkerTitle('');
      setMarkerVersion('');
      setMarkerFormOpen(false);
    } catch (error) {
      setMarkerError(describeApiError(error));
    } finally {
      setMarkerSubmitting(false);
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
    <section
      ref={detailPanelRef}
      tabIndex={-1}
      className="panel detail-panel focus-target"
      aria-labelledby="detail-heading"
    >
      {onBackToList !== undefined && (
        <div className="detail-back-bar">
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            onClick={onBackToList}
          >
            ← Back to services
          </button>
        </div>
      )}
      {detailState.kind === 'loading' && (
        <>
          <h2 id="detail-heading">Service detail</h2>
          <p className="state-message">Loading service detail…</p>
        </>
      )}

      {detailState.kind === 'error' && (
        <>
          <h2 id="detail-heading">Service detail</h2>
          <div role="alert" className="error-recovery-box">
            <p className="state-message">{detailState.message}</p>
            <button
              type="button"
              className="btn btn-secondary btn-compact"
              onClick={() => setRetryNonce((n) => n + 1)}
            >
              Retry
            </button>
          </div>
        </>
      )}

      {detailState.kind === 'ready' && (() => {
        const openIncidentCount =
          incidentsState.kind === 'ready'
            ? incidentsState.items.filter((i) => i.status === 'open').length
            : 0;
        const isMuted = activeMute !== null && activeMute.mutedUntil > nowMs;
        return (
          <div className="service-detail-header">
            <div className="service-header-top">
              <h2 id="detail-heading">{detailState.detail.service.name}</h2>
              <div className="service-header-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-compact"
                  disabled={sendingHeartbeat}
                  onClick={() => void handleSendHeartbeat()}
                >
                  {sendingHeartbeat ? 'Sending…' : 'Send heartbeat'}
                </button>
                {!isMuted && !muteFormOpen && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-compact"
                    onClick={() => {
                      setMuteFormOpen(true);
                      setMuteError(null);
                    }}
                  >
                    Mute notifications
                  </button>
                )}
              </div>
            </div>

            <div
              ref={heartbeatSectionRef}
              tabIndex={-1}
              aria-label="Service heartbeat status"
              className="service-status-strip focus-target"
            >
              <span className="status-strip-group">
                <span className="status-strip-label">Heartbeat</span>
                <StatusBadge status={detailState.detail.status} />
                {detailState.detail.latestHeartbeat !== undefined && (
                  <span
                    className="service-hb-age tabular"
                    data-testid="service-heartbeat-age"
                    title={formatServerTimestamp(detailState.detail.latestHeartbeat.receivedAt)}
                  >
                    {detailState.detail.status === 'stale' ? 'last ' : ''}
                    {formatSampleAge(detailState.detail.latestHeartbeat.receivedAt, nowMs)}
                  </span>
                )}
              </span>

              {incidentsState.kind === 'ready' && (
                <>
                  <span className="status-strip-sep" aria-hidden="true">·</span>
                  <span
                    className="service-incident-state"
                    data-testid="service-incident-state"
                    data-open={openIncidentCount > 0 ? 'true' : 'false'}
                  >
                    {openIncidentCount > 0
                      ? `${String(openIncidentCount)} open ${openIncidentCount === 1 ? 'incident' : 'incidents'}`
                      : 'No open incidents'}
                  </span>
                </>
              )}

              {detailState.detail.status !== 'unknown' &&
                serviceLatestSampleTs !== null && (() => {
                  const isFresh = nowMs - serviceLatestSampleTs <= LIVE_TELEMETRY_FRESHNESS_MS;
                  const ageLabel = formatSampleAge(serviceLatestSampleTs, nowMs);
                  return (
                    <>
                      <span className="status-strip-sep" aria-hidden="true">·</span>
                      <span
                        className={isFresh ? 'telemetry-confirmed-inline' : 'telemetry-stored-inline'}
                        data-telemetry-freshness={isFresh ? 'live' : 'stored'}
                      >
                        {isFresh
                          ? `Receiving live measurements — latest service sample ${ageLabel}.`
                          : `Telemetry received — latest service sample ${ageLabel} (historical).`}
                      </span>
                    </>
                  );
                })()}
            </div>

            <details className="service-details-disclosure" data-testid="service-details-disclosure">
              <summary className="service-details-summary">Details</summary>
              <dl className="meta-grid service-details-grid">
                <div>
                  <dt>Service ID</dt>
                  <dd className="mono-id">{detailState.detail.service.id}</dd>
                </div>
                <div>
                  <dt>Registered</dt>
                  <dd className="tabular">
                    {formatServerTimestamp(detailState.detail.service.createdAt)}
                  </dd>
                </div>
                <div>
                  <dt>Latest heartbeat</dt>
                  <dd className="tabular">
                    {detailState.detail.latestHeartbeat !== undefined
                      ? formatServerTimestamp(detailState.detail.latestHeartbeat.receivedAt)
                      : 'No heartbeat recorded'}
                  </dd>
                </div>
                {detailState.detail.service.description !== undefined &&
                  detailState.detail.service.description.length > 0 && (
                    <div>
                      <dt>Description</dt>
                      <dd>{detailState.detail.service.description}</dd>
                    </div>
                  )}
                {impactState.kind === 'ready' && impactState.impact.upstream.length > 0 && (
                  <div>
                    <dt>Depends on</dt>
                    <dd>
                      {impactState.impact.upstream.map((node, i) => (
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
                      ))}
                    </dd>
                  </div>
                )}
                {impactState.kind === 'ready' && impactState.impact.downstream.length > 0 && (
                  <div>
                    <dt>Downstream impact</dt>
                    <dd>
                      {impactState.impact.downstream.map((node, i) => (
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
                      ))}
                    </dd>
                  </div>
                )}
              </dl>
            </details>

            {heartbeatFeedback !== null && (
              <p className="feedback-note" role="status">
                {heartbeatFeedback}
              </p>
            )}

            {isMuted && activeMute !== null && (
              <div className="root-cause-banner" data-testid="active-mute-banner" role="status">
                <div>
                  <strong>Notifications muted</strong> until{' '}
                  <span className="tabular">
                    {new Date(activeMute.mutedUntil).toLocaleString()}
                  </span>
                  {activeMute.reason !== undefined ? ` — ${activeMute.reason}` : ''}. Health and
                  incidents continue to be recorded.
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-compact"
                  disabled={muteSubmitting}
                  onClick={() => void handleEndMute()}
                >
                  {muteSubmitting ? 'Ending…' : 'End mute early'}
                </button>
              </div>
            )}

            {!isMuted && muteFormOpen && (
              <form
                className="register-form"
                aria-label="Maintenance and alert muting"
                onSubmit={(e) => void handleStartMute(e)}
                noValidate
              >
                <div className="form-field">
                  <label htmlFor="mute-duration-select">Mute duration</label>
                  <select
                    id="mute-duration-select"
                    value={muteDurationMinutes}
                    onChange={(e) => setMuteDurationMinutes(e.target.value)}
                  >
                    <option value="15">15 minutes</option>
                    <option value="60">1 hour</option>
                    <option value="240">4 hours</option>
                    <option value="1440">24 hours</option>
                  </select>
                </div>
                <div className="form-field">
                  <label htmlFor="mute-reason-input">Maintenance reason (optional)</label>
                  <input
                    id="mute-reason-input"
                    type="text"
                    value={muteReason}
                    onChange={(e) => setMuteReason(e.target.value)}
                    placeholder="e.g. Planned schema migration"
                  />
                </div>
                {muteError !== null && (
                  <p role="alert" className="form-error">
                    {muteError}
                  </p>
                )}
                <div className="form-actions" style={{ gap: '0.5rem' }}>
                  <button
                    type="button"
                    className="btn btn-ghost btn-compact"
                    onClick={() => setMuteFormOpen(false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn btn-primary btn-compact"
                    disabled={muteSubmitting}
                  >
                    {muteSubmitting ? 'Muting…' : 'Start mute'}
                  </button>
                </div>
              </form>
            )}

            {impactState.kind === 'ready' && impactState.impact.affectedUpstream.length > 0 && (
              <div className="root-cause-banner" role="status">
                <strong>Potential upstream cause:</strong>{' '}
                {impactState.impact.affectedUpstream.map((node, index) => (
                  <span key={node.id}>
                    {index > 0 ? '; ' : ''}
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => onSelectService?.(node.id)}
                    >
                      {node.name}
                    </button>{' '}
                    ({describeUpstreamClue(node.status, node.openIncidentCount)})
                  </span>
                ))}
              </div>
            )}

            {(detailState.detail.status === 'unknown' ||
              (measurementsState.kind === 'ready' && serviceLatestSampleTs === null)) && (() => {
              const hasHeartbeat = detailState.detail.status !== 'unknown';
              const setupCommand = buildHeartbeatSetupCommand(
                apiBaseUrl,
                detailState.detail.service.id,
                authEnabled,
              );
              const measurementCommand = buildMeasurementSetupCommand(
                apiBaseUrl,
                detailState.detail.service.id,
                authEnabled,
              );
              const powerShellMeasurementCommand = buildPowerShellMeasurementSetupCommand(
                apiBaseUrl,
                detailState.detail.service.id,
                authEnabled,
              );
              return (
                <div className="setup-card" role="region" aria-label="Service setup">
                  <ol className="setup-steps" data-testid="setup-progress" aria-label="Setup checklist">
                    <li className="setup-step" data-done="true">
                      ✓ Service registered
                    </li>
                    <li className="setup-step" data-done={hasHeartbeat ? 'true' : 'false'}>
                      {hasHeartbeat ? '✓ First heartbeat received' : '2. Send first heartbeat'}
                    </li>
                    <li className="setup-step" data-done="false">
                      3. Stream first measurement
                    </li>
                  </ol>

                  {!hasHeartbeat ? (
                    <>
                      <div className="setup-card-header">
                        <div>
                          <strong>Waiting for first heartbeat</strong>
                          <p className="panel-subtitle">
                            Send a heartbeat from your service (or click Send heartbeat above) to
                            activate staleness monitoring, then stream numeric measurements.
                          </p>
                          {authEnabled && (
                            <p className="setup-auth-note">
                              Authentication is enabled. Replace <code>&lt;SERVICE_TOKEN&gt;</code>{' '}
                              with a scoped token issued for this service.
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          className="btn btn-secondary btn-compact"
                          onClick={() => void handleCopySetupCommand(detailState.detail.service.id)}
                        >
                          {copiedCommand ? 'Copied' : 'Copy setup command'}
                        </button>
                      </div>
                      <pre className="setup-code">
                        <code>{setupCommand}</code>
                      </pre>
                    </>
                  ) : (
                    <>
                      <div className="setup-card-header">
                        <div>
                          <strong>Waiting for first measurement</strong>
                          <p className="panel-subtitle">
                            Heartbeats are active. Send a numeric measurement to populate charts and
                            enable threshold rules.
                          </p>
                          {authEnabled && (
                            <p className="setup-auth-note">
                              Authentication is enabled. Replace <code>&lt;SERVICE_TOKEN&gt;</code>{' '}
                              with a scoped token issued for this service.
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="setup-command-block">
                        <div className="setup-command-bar">
                          <span className="setup-command-label">Shell (bash / sh)</span>
                          <button
                            type="button"
                            className="btn btn-secondary btn-compact"
                            onClick={() =>
                              void handleCopyMeasurementCommand(detailState.detail.service.id)
                            }
                          >
                            {copiedMeasurementCommand ? 'Copied' : 'Copy measurement command'}
                          </button>
                        </div>
                        <pre className="setup-code" data-testid="measurement-cmd-shell">
                          <code>{measurementCommand}</code>
                        </pre>
                      </div>

                      <div className="setup-command-block">
                        <div className="setup-command-bar">
                          <span className="setup-command-label">PowerShell</span>
                          <button
                            type="button"
                            className="btn btn-secondary btn-compact"
                            onClick={() =>
                              void handleCopyPowerShellMeasurementCommand(
                                detailState.detail.service.id,
                              )
                            }
                          >
                            {copiedPowerShellCommand ? 'Copied' : 'Copy PowerShell command'}
                          </button>
                        </div>
                        <pre className="setup-code" data-testid="measurement-cmd-powershell">
                          <code>{powerShellMeasurementCommand}</code>
                        </pre>
                      </div>
                    </>
                  )}
                </div>
              );
            })()}
          </div>
        );
      })()}

      <div
        ref={metricsSectionRef}
        tabIndex={-1}
        aria-label="Service telemetry and charts"
        className="telemetry-primary-section focus-target"
      >
        <div className="telemetry-toolbar">
          <div className="telemetry-toolbar-left">
            <h3>Telemetry</h3>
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

          <div className="telemetry-toolbar-right">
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
              <button type="submit" className="btn btn-secondary btn-compact">
                Apply
              </button>
              {appliedMetric !== undefined && (
                <button
                  type="button"
                  className="btn btn-ghost btn-compact"
                  onClick={() => {
                    setMetricInput('');
                    setAppliedMetric(undefined);
                  }}
                >
                  Clear
                </button>
              )}
            </form>
            {!markerFormOpen && (
              <button
                type="button"
                className="btn btn-secondary btn-compact"
                onClick={() => {
                  setMarkerFormOpen(true);
                  setMarkerError(null);
                }}
              >
                Record change marker
              </button>
            )}
          </div>
        </div>

        {markerFormOpen && (
          <form
            className="register-form"
            aria-label="Change markers"
            onSubmit={(e) => void handleRecordMarker(e)}
            noValidate
          >
            <div className="form-field">
              <label htmlFor="marker-kind-select">Change type</label>
              <select
                id="marker-kind-select"
                value={markerKind}
                onChange={(e) => setMarkerKind(e.target.value as ChangeMarkerKind)}
              >
                <option value="deployment">Deployment / release</option>
                <option value="config">Configuration change</option>
              </select>
            </div>
            <div className="form-field">
              <label htmlFor="marker-title-input">Change title</label>
              <input
                id="marker-title-input"
                type="text"
                value={markerTitle}
                onChange={(e) => setMarkerTitle(e.target.value)}
                placeholder="e.g. Deploy checkout v2.4.0"
              />
            </div>
            <div className="form-field">
              <label htmlFor="marker-version-input">Version or SHA (optional)</label>
              <input
                id="marker-version-input"
                type="text"
                value={markerVersion}
                onChange={(e) => setMarkerVersion(e.target.value)}
                placeholder="e.g. v2.4.0"
              />
            </div>
            {markerError !== null && (
              <p role="alert" className="form-error">
                {markerError}
              </p>
            )}
            <div className="form-actions" style={{ gap: '0.5rem' }}>
              <button
                type="button"
                className="btn btn-ghost btn-compact"
                onClick={() => setMarkerFormOpen(false)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-primary btn-compact"
                disabled={markerSubmitting}
              >
                {markerSubmitting ? 'Recording…' : 'Save marker'}
              </button>
            </div>
          </form>
        )}

        {missingMetricNotice !== null && (
          <p className="rule-warning" role="status">
            {missingMetricNotice}
          </p>
        )}

        {measurementsState.kind === 'loading' && (
          <p className="state-message">Loading measurements…</p>
        )}

        {measurementsState.kind === 'error' && (
          <div role="alert" className="error-recovery-box">
            <p className="state-message">{measurementsState.message}</p>
            <button
              type="button"
              className="btn btn-secondary btn-compact"
              onClick={() => setRetryNonce((n) => n + 1)}
            >
              Retry
            </button>
          </div>
        )}

        {measurementsState.kind === 'ready' && measurementsState.items.length === 0 && (
          appliedMetric !== undefined ? (
            <div className="empty-inline-box" data-testid="filtered-empty-measurements">
              <p className="empty-inline">
                No measurements match metric filter &ldquo;{appliedMetric}&rdquo;.
              </p>
              <button
                type="button"
                className="btn btn-secondary btn-compact"
                onClick={() => {
                  setMetricInput('');
                  setAppliedMetric(undefined);
                }}
              >
                Clear metric filter
              </button>
            </div>
          ) : (
            <p className="empty-inline" data-testid="waiting-for-telemetry">
              Waiting for telemetry — no measurements recorded for this service yet.
            </p>
          )
        )}

        {measurementsState.kind === 'ready' && measurementsState.items.length > 0 && (
          <>
            <MetricChart
              measurements={measurementsState.items}
              markers={markers}
              rules={rulesState.kind === 'ready' ? rulesState.rules : []}
              incidents={incidentsState.kind === 'ready' ? incidentsState.items : []}
              rollupWindowMs={summaryWindowMs}
              nowMs={nowMs}
              selectedMetric={selectedChartMetric}
              onSelectMetric={setSelectedChartMetric}
              onCreateRuleForMetric={handleOpenRuleFromChart}
            />
            <div className="raw-samples-disclosure">
              <button
                type="button"
                className="btn btn-secondary btn-compact"
                aria-expanded={rawSamplesOpen}
                aria-controls="raw-samples-table"
                onClick={() => setRawSamplesOpen((open) => !open)}
              >
                {rawSamplesOpen
                  ? `Hide raw samples (${String(measurementsState.items.length)})`
                  : `Show raw samples (${String(measurementsState.items.length)})`}
              </button>
              {measurementsState.nextCursor !== undefined && (
                <button
                  type="button"
                  className="btn btn-secondary btn-compact"
                  disabled={loadingMore}
                  onClick={() => void handleLoadMoreMeasurements()}
                >
                  {loadingMore ? 'Loading more…' : 'Load more measurements'}
                </button>
              )}
            </div>
            {rawSamplesOpen && (
              <div id="raw-samples-table" className="table-well">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Metric</th>
                      <th scope="col" className="num-col">
                        Value
                      </th>
                      <th scope="col">Event time (local / UTC)</th>
                      <th scope="col">Received (UTC)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {measurementsState.items.map((item) => (
                      <tr key={item.id}>
                        <td className="mono-cell">{item.metric}</td>
                        <td className="num-col tabular">{item.value}</td>
                        <td className="tabular" title={formatServerTimestamp(item.eventTimestamp)}>
                          {new Date(item.eventTimestamp).toLocaleTimeString()} (
                          {formatServerTimestamp(item.eventTimestamp)})
                        </td>
                        <td className="tabular">{formatServerTimestamp(item.receivedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {loadMoreError !== null && (
              <p role="alert" className="state-message">
                {loadMoreError}
              </p>
            )}
          </>
        )}
      </div>

      <div className="sub-section">
        <div className="sub-section-header">
          <h3>
            Metric rollups ({SUMMARY_WINDOWS.find((w) => w.ms === summaryWindowMs)?.label ?? '5m'})
          </h3>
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
            className="btn btn-secondary btn-compact"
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
                    <td className="tabular" title={formatExactUtc(incident.openedAt)}>
                      {formatLocalDateTime(incident.openedAt)}
                    </td>
                    <td
                      className="tabular"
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
