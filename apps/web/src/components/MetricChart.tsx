import {
  formatServerTimestamp,
  toServerTimestamp,
  type ChangeMarkerResponse,
  type IncidentResponse,
  type MeasurementResponse,
  type MetricRuleOperator,
  type MetricRuleResponse,
} from '@pulseboard/shared';
import { useEffect, useId, useMemo, useState } from 'react';

/**
 * Explicit cutoff for distinguishing live telemetry from historical/stored
 * telemetry across the service detail banner and chart.
 */
export const LIVE_TELEMETRY_FRESHNESS_MS = 60_000;

export interface MetricChartProps {
  readonly measurements: readonly MeasurementResponse[];
  readonly markers?: readonly ChangeMarkerResponse[];
  readonly rules?: readonly MetricRuleResponse[];
  readonly incidents?: readonly IncidentResponse[];
  readonly rollupWindowMs?: number;
  readonly nowMs?: number;
  readonly selectedMetric?: string | null;
  readonly onSelectMetric?: (metric: string) => void;
  readonly onCreateRuleForMetric?: (metric: string) => void;
}

const DESKTOP_CHART = {
  width: 640,
  height: 172,
  padLeft: 52,
  padRight: 18,
  padTop: 16,
  padBottom: 26,
  axisFontSize: 10,
  thresholdFontSize: 10,
} as const;

const NARROW_CHART = {
  width: 340,
  height: 184,
  padLeft: 42,
  padRight: 16,
  padTop: 22,
  padBottom: 28,
  axisFontSize: 11,
  thresholdFontSize: 11,
} as const;

const NARROW_MEDIA_QUERY = '(max-width: 60rem)';

function getInitialNarrow(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia(NARROW_MEDIA_QUERY).matches;
}

const OPERATOR_SYMBOLS: Readonly<Record<MetricRuleOperator, string>> = {
  gt: '>',
  gte: '>=',
  lt: '<',
  lte: '<=',
};

function isValueBreachingRule(value: number, rule: MetricRuleResponse): boolean {
  switch (rule.operator) {
    case 'gt':
      return value > rule.threshold;
    case 'gte':
      return value >= rule.threshold;
    case 'lt':
      return value < rule.threshold;
    case 'lte':
      return value <= rule.threshold;
  }
}

function formatAxisNumber(value: number): string {
  if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

/** Infers a concise display unit from common metric naming conventions. */
export function inferMetricUnit(metric: string): string | null {
  const lower = metric.toLowerCase();
  if (lower.endsWith('_ms') || lower.includes('latency') || lower.endsWith('ms')) return 'ms';
  if (lower.endsWith('_pct') || lower.endsWith('_percent') || lower.includes('percent')) return '%';
  if (lower.endsWith('_bytes') || lower.endsWith('_b')) return 'B';
  if (lower.endsWith('_kb')) return 'KB';
  if (lower.endsWith('_mb')) return 'MB';
  if (lower.endsWith('_gb')) return 'GB';
  if (lower.endsWith('_sec') || lower.endsWith('_seconds') || lower.endsWith('_s')) return 's';
  if (lower.endsWith('_rps') || lower.includes('req_per_sec')) return 'req/s';
  return null;
}

function formatLocalTime(timestampMs: number, compact = false): string {
  return new Date(timestampMs).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    ...(compact ? { hour12: false } : {}),
  });
}

function formatUtcShort(timestampMs: number): string {
  return `${formatServerTimestamp(toServerTimestamp(timestampMs)).slice(11, 19)} UTC`;
}

export function formatSampleAge(timestampMs: number, nowMs: number = Date.now()): string {
  const ageSec = Math.max(0, Math.round((nowMs - timestampMs) / 1000));
  if (ageSec < 60) return `${String(ageSec)}s ago`;
  const mins = Math.floor(ageSec / 60);
  if (mins < 60) return `${String(mins)}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${String(hours)}h ago`;
  const days = Math.floor(hours / 24);
  return `${String(days)}d ago`;
}

function formatRollupWindowLabel(windowMs: number): string {
  if (windowMs % 3_600_000 === 0) return `${String(windowMs / 3_600_000)}h`;
  return `${String(Math.round(windowMs / 60_000))}m`;
}

/**
 * Zero-dependency, keyboard-accessible SVG time-series chart with unit inference,
 * applicable rule thresholds, change & incident markers, and readable local + UTC times.
 */
export function MetricChart({
  measurements,
  markers = [],
  rules = [],
  incidents = [],
  rollupWindowMs,
  nowMs,
  selectedMetric: controlledSelectedMetric,
  onSelectMetric,
  onCreateRuleForMetric,
}: MetricChartProps) {
  const gradientId = useId();
  const metricNames = useMemo(() => {
    const set = new Set<string>();
    for (const m of measurements) {
      set.add(m.metric);
    }
    return [...set].sort();
  }, [measurements]);

  const [uncontrolledSelectedMetric, setUncontrolledSelectedMetric] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [isNarrow, setIsNarrow] = useState<boolean>(getInitialNarrow);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const media = window.matchMedia(NARROW_MEDIA_QUERY);
    setIsNarrow(media.matches);
    const onChange = (event: MediaQueryListEvent): void => {
      setIsNarrow(event.matches);
    };
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', onChange);
      return () => media.removeEventListener('change', onChange);
    }
    return undefined;
  }, []);

  const dims = isNarrow ? NARROW_CHART : DESKTOP_CHART;
  const CHART_WIDTH = dims.width;
  const CHART_HEIGHT = dims.height;
  const PAD_LEFT = dims.padLeft;
  const PAD_RIGHT = dims.padRight;
  const PAD_TOP = dims.padTop;
  const PAD_BOTTOM = dims.padBottom;

  const selectedMetric =
    controlledSelectedMetric !== undefined ? controlledSelectedMetric : uncontrolledSelectedMetric;

  const handleSelectMetric = (metric: string): void => {
    if (onSelectMetric !== undefined) {
      onSelectMetric(metric);
    } else {
      setUncontrolledSelectedMetric(metric);
    }
    setHoveredId(null);
  };

  const activeMetric =
    selectedMetric !== null && metricNames.includes(selectedMetric)
      ? selectedMetric
      : (metricNames[0] ?? null);

  const series = useMemo(() => {
    if (activeMetric === null) return [];
    return measurements
      .filter((m) => m.metric === activeMetric)
      .slice()
      .sort((a, b) => a.eventTimestamp - b.eventTimestamp || a.receivedAt - b.receivedAt);
  }, [measurements, activeMetric]);

  if (activeMetric === null || series.length === 0) {
    return null;
  }

  const unit = inferMetricUnit(activeMetric);
  const unitSuffix = unit !== null ? ` ${unit}` : '';
  const applicableRules = rules.filter((r) => r.metric === activeMetric);

  const values = [...series.map((p) => p.value), ...applicableRules.map((r) => r.threshold)];
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const midVal = (minVal + maxVal) / 2;
  const valueSpan = maxVal - minVal === 0 ? 1 : maxVal - minVal;

  const minTs = series[0]!.eventTimestamp;
  const maxTs = series[series.length - 1]!.eventTimestamp;
  const tsSpan = maxTs - minTs === 0 ? 1 : maxTs - minTs;

  const plotWidth = CHART_WIDTH - PAD_LEFT - PAD_RIGHT;
  const plotHeight = CHART_HEIGHT - PAD_TOP - PAD_BOTTOM;

  const valueToY = (value: number): number => {
    const yRatio = maxVal === minVal ? 0.5 : (value - minVal) / valueSpan;
    return PAD_TOP + (1 - yRatio) * plotHeight;
  };

  const tsToX = (ts: number): number => {
    const xRatio = maxTs === minTs ? 0.5 : (ts - minTs) / tsSpan;
    return PAD_LEFT + xRatio * plotWidth;
  };

  const points = series.map((sample, index) => {
    const xRatio =
      series.length === 1
        ? 0.5
        : maxTs === minTs
          ? index / (series.length - 1)
          : (sample.eventTimestamp - minTs) / tsSpan;
    const x = PAD_LEFT + xRatio * plotWidth;
    const y = valueToY(sample.value);
    return { x, y, sample };
  });

  const linePath = points
    .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
    .join(' ');

  const areaPath =
    points.length > 1
      ? `${linePath} L ${points[points.length - 1]!.x.toFixed(1)} ${String(PAD_TOP + plotHeight)} L ${points[0]!.x.toFixed(1)} ${String(PAD_TOP + plotHeight)} Z`
      : '';

  const referenceNow = nowMs ?? Date.now();
  const latest = series[series.length - 1]!;
  const focusedPoint =
    hoveredId !== null ? (points.find((p) => p.sample.id === hoveredId) ?? null) : null;
  const readoutSample = focusedPoint?.sample ?? latest;
  const latestPoint = points[points.length - 1]!;
  const latestAgeMs = Math.max(0, referenceNow - latest.eventTimestamp);
  const outsideRollupWindow =
    rollupWindowMs !== undefined && latestAgeMs > rollupWindowMs;

  const latestBreaching =
    applicableRules.length > 0 &&
    applicableRules.some((r) => isValueBreachingRule(latest.value, r));
  const relevantThresholdIncidents = incidents.filter((incident) => {
    if (incident.incidentType !== 'METRIC_THRESHOLD') return false;
    if (incident.evidence === undefined) return true;
    return incident.evidence.breachedRules.some((r) => r.metric === activeMetric);
  });
  const hasOpenThresholdIncident = relevantThresholdIncidents.some((i) => i.status === 'open');
  const hasResolvedThresholdIncident = relevantThresholdIncidents.some(
    (i) => i.status === 'resolved',
  );
  const chartRuleState:
    | 'incident_open'
    | 'incident_resolved'
    | 'sample_crossing'
    | 'normal'
    | null = hasOpenThresholdIncident
    ? 'incident_open'
    : hasResolvedThresholdIncident
      ? 'incident_resolved'
      : applicableRules.length === 0
        ? null
        : latestBreaching
          ? 'sample_crossing'
          : 'normal';

  const visibleMarkers = markers
    .filter((m) => m.timestamp >= minTs && m.timestamp <= maxTs)
    .map((marker) => ({ marker, x: tsToX(marker.timestamp) }));

  const visibleIncidentEvents = incidents.flatMap((incident) => {
    const events: Array<{
      readonly key: string;
      readonly kind: 'opened' | 'resolved';
      readonly timestamp: number;
      readonly label: string;
      readonly x: number;
    }> = [];
    if (incident.openedAt >= minTs && incident.openedAt <= maxTs) {
      events.push({
        key: `${incident.id}-open`,
        kind: 'opened',
        timestamp: incident.openedAt,
        label: `Incident opened (${incident.incidentType})`,
        x: tsToX(incident.openedAt),
      });
    }
    if (
      incident.resolvedAt !== null &&
      incident.resolvedAt >= minTs &&
      incident.resolvedAt <= maxTs
    ) {
      events.push({
        key: `${incident.id}-resolved`,
        kind: 'resolved',
        timestamp: incident.resolvedAt,
        label: `Incident resolved (${incident.incidentType})`,
        x: tsToX(incident.resolvedAt),
      });
    }
    return events;
  });

  return (
    <div className="metric-chart-card">
      <div className="metric-chart-header">
        <div className="metric-chart-meta">
          <span className="metric-chip mono-cell">{activeMetric}</span>
          {unit !== null && <span className="metric-unit-badge">{unit}</span>}
          <span className="metric-chart-reading tabular" data-testid="chart-current-reading">
            <span className="metric-chart-reading-label">
              {focusedPoint !== null ? 'Selected' : 'Current'}
            </span>
            <strong className="metric-chart-reading-value">
              {formatAxisNumber(readoutSample.value)}
              {unitSuffix}
            </strong>
          </span>
          {chartRuleState !== null && (
            <span
              className="status-pill"
              data-testid="chart-rule-status"
              data-status={
                chartRuleState === 'incident_open' || chartRuleState === 'sample_crossing'
                  ? 'stale'
                  : 'healthy'
              }
            >
              {chartRuleState === 'incident_open'
                ? 'Threshold incident open'
                : chartRuleState === 'incident_resolved'
                  ? 'Incident resolved'
                  : chartRuleState === 'sample_crossing'
                    ? 'Sample crosses threshold'
                    : 'Within threshold'}
            </span>
          )}
          <span className="metric-chart-stat tabular">
            <span
              className="metric-chart-time"
              title={formatServerTimestamp(readoutSample.eventTimestamp)}
            >
              {formatLocalTime(readoutSample.eventTimestamp)} (
              {formatUtcShort(readoutSample.eventTimestamp)})
            </span>
            <span className="metric-chart-count"> · {series.length} pts</span>
          </span>
        </div>

        <div className="metric-chart-actions">
          {metricNames.length > 1 && (
            <div className="filter-group" role="group" aria-label="Select chart metric">
              {metricNames.map((name) => (
                <button
                  key={name}
                  type="button"
                  className="btn btn-filter"
                  aria-pressed={activeMetric === name}
                  onClick={() => {
                    handleSelectMetric(name);
                  }}
                >
                  {name}
                </button>
              ))}
            </div>
          )}
          {onCreateRuleForMetric !== undefined && (
            <button
              type="button"
              className="btn btn-secondary btn-compact"
              onClick={() => onCreateRuleForMetric(activeMetric)}
            >
              Create rule for {activeMetric}
            </button>
          )}
        </div>
      </div>

      <div className="chart-well">
        <svg
          className="metric-svg"
          viewBox={`0 0 ${String(CHART_WIDTH)} ${String(CHART_HEIGHT)}`}
          role="img"
          aria-label={`Time-series chart for ${activeMetric}${unit !== null ? ` (${unit})` : ''}: ${String(series.length)} points, min ${formatAxisNumber(minVal)}${unitSuffix}, max ${formatAxisNumber(maxVal)}${unitSuffix}, latest ${formatAxisNumber(latest.value)}${unitSuffix}`}
          onMouseLeave={() => setHoveredId(null)}
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.28" />
              <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.01" />
            </linearGradient>
          </defs>

          {/* Horizontal grid lines */}
          <line
            x1={PAD_LEFT}
            y1={PAD_TOP}
            x2={CHART_WIDTH - PAD_RIGHT}
            y2={PAD_TOP}
            className="chart-grid-line"
          />
          {!isNarrow && (
            <line
              x1={PAD_LEFT}
              y1={PAD_TOP + plotHeight / 2}
              x2={CHART_WIDTH - PAD_RIGHT}
              y2={PAD_TOP + plotHeight / 2}
              className="chart-grid-line"
            />
          )}
          <line
            x1={PAD_LEFT}
            y1={PAD_TOP + plotHeight}
            x2={CHART_WIDTH - PAD_RIGHT}
            y2={PAD_TOP + plotHeight}
            className="chart-grid-line"
          />

          {/* Y-axis labels (reduced tick density on narrow viewports) */}
          <text
            x={PAD_LEFT - 6}
            y={PAD_TOP + 4}
            textAnchor="end"
            className="chart-axis-label"
            fontSize={dims.axisFontSize}
          >
            {formatAxisNumber(maxVal)}
          </text>
          {!isNarrow && maxVal !== minVal && (
            <text
              x={PAD_LEFT - 6}
              y={PAD_TOP + plotHeight / 2 + 4}
              textAnchor="end"
              className="chart-axis-label"
              fontSize={dims.axisFontSize}
            >
              {formatAxisNumber(midVal)}
            </text>
          )}
          <text
            x={PAD_LEFT - 6}
            y={PAD_TOP + plotHeight + 4}
            textAnchor="end"
            className="chart-axis-label"
            fontSize={dims.axisFontSize}
          >
            {formatAxisNumber(minVal)}
          </text>

          {/* Applicable metric rule threshold lines */}
          {applicableRules.map((rule) => {
            const y = valueToY(rule.threshold);
            const opSymbol = OPERATOR_SYMBOLS[rule.operator];
            const labelY = y - 6 < PAD_TOP + 10 ? y + 13 : y - 5;
            return (
              <g key={rule.id} className="chart-threshold-line">
                <line
                  x1={PAD_LEFT}
                  y1={y}
                  x2={CHART_WIDTH - PAD_RIGHT}
                  y2={y}
                  stroke="var(--status-danger)"
                  strokeWidth="1.5"
                  strokeDasharray="6 4"
                />
                <text
                  x={isNarrow ? PAD_LEFT + 4 : CHART_WIDTH - PAD_RIGHT - 2}
                  y={labelY}
                  textAnchor={isNarrow ? 'start' : 'end'}
                  fill="var(--status-danger)"
                  fontSize={dims.thresholdFontSize}
                  fontWeight="600"
                >
                  {`Rule ${opSymbol} ${formatAxisNumber(rule.threshold)}${unitSuffix}`}
                </text>
              </g>
            );
          })}

          {/* Gradient area fill & series line */}
          {areaPath.length > 0 && <path d={areaPath} fill={`url(#${gradientId})`} />}
          {points.length > 1 && <path d={linePath} className="chart-line" />}

          {/* Incident open / resolved markers within visible time range */}
          {visibleIncidentEvents.map((evt) => (
            <g key={evt.key} className="chart-incident-marker">
              <line
                x1={evt.x}
                y1={PAD_TOP}
                x2={evt.x}
                y2={PAD_TOP + plotHeight}
                stroke={evt.kind === 'opened' ? 'var(--status-danger)' : 'var(--status-ok)'}
                strokeWidth="1.5"
                strokeDasharray="3 3"
              />
              <circle
                cx={evt.x}
                cy={PAD_TOP + plotHeight}
                r="4"
                fill={evt.kind === 'opened' ? 'var(--status-danger)' : 'var(--status-ok)'}
              >
                <title>{`${evt.label} at ${formatServerTimestamp(toServerTimestamp(evt.timestamp))}`}</title>
              </circle>
            </g>
          ))}

          {/* Deployment and configuration change markers within the visible time range */}
          {visibleMarkers.map(({ marker, x }) => (
            <g key={marker.id} className="chart-change-marker">
              <line
                x1={x}
                y1={PAD_TOP}
                x2={x}
                y2={PAD_TOP + plotHeight}
                stroke="var(--status-warn)"
                strokeWidth="1.5"
                strokeDasharray="4 3"
              />
              <polygon
                points={`${x.toFixed(1)},${String(PAD_TOP - 4)} ${(x + 4.5).toFixed(1)},${String(PAD_TOP + 1)} ${x.toFixed(1)},${String(PAD_TOP + 6)} ${(x - 4.5).toFixed(1)},${String(PAD_TOP + 1)}`}
                fill="var(--status-warn)"
              >
                <title>
                  {`${marker.kind === 'deployment' ? 'Deployment' : 'Config change'}: ${marker.title}${marker.version !== undefined ? ` (${marker.version})` : ''} at ${formatServerTimestamp(marker.timestamp)}`}
                </title>
              </polygon>
            </g>
          ))}

          {/* Vertical crosshair on hovered/focused point */}
          {focusedPoint !== null && (
            <line
              x1={focusedPoint.x}
              y1={PAD_TOP}
              x2={focusedPoint.x}
              y2={PAD_TOP + plotHeight}
              className="chart-crosshair"
            />
          )}

          {/* Subtle halo on latest sample */}
          <circle cx={latestPoint.x} cy={latestPoint.y} r="7" className="chart-latest-halo" />

          {/* Data points (keyboard focusable, highlighting breaching values) */}
          {points.map(({ x, y, sample }) => {
            const isHovered = hoveredId === sample.id;
            const isBreachPoint = applicableRules.some((r) =>
              isValueBreachingRule(sample.value, r),
            );
            return (
              <circle
                key={sample.id}
                cx={x}
                cy={y}
                r={isHovered ? 5.5 : isBreachPoint ? 4.4 : 3.4}
                tabIndex={0}
                className={isBreachPoint ? 'chart-point chart-point-breach' : 'chart-point'}
                onMouseEnter={() => setHoveredId(sample.id)}
                onFocus={() => setHoveredId(sample.id)}
                onBlur={() => setHoveredId(null)}
              >
                <title>
                  {`${sample.metric}: ${String(sample.value)}${unitSuffix}${isBreachPoint ? ' (sample crosses threshold)' : ''} at ${formatLocalTime(sample.eventTimestamp)} (${formatServerTimestamp(sample.eventTimestamp)})`}
                </title>
              </circle>
            );
          })}

          {/* X-axis start / end timestamps (local time, UTC on title) */}
          <text
            x={PAD_LEFT}
            y={CHART_HEIGHT - 8}
            textAnchor="start"
            className="chart-axis-label"
            fontSize={dims.axisFontSize}
          >
            <title>{formatServerTimestamp(minTs)}</title>
            {formatLocalTime(minTs, isNarrow)}
          </text>
          <text
            x={CHART_WIDTH - PAD_RIGHT}
            y={CHART_HEIGHT - 8}
            textAnchor="end"
            className="chart-axis-label"
            fontSize={dims.axisFontSize}
          >
            <title>{formatServerTimestamp(maxTs)}</title>
            {formatLocalTime(maxTs, isNarrow)}
          </text>
        </svg>
      </div>

      <div className="chart-footer-meta tabular">
        <span title={`${formatServerTimestamp(minTs)} – ${formatServerTimestamp(maxTs)}`}>
          Range: {formatLocalTime(minTs)} – {formatLocalTime(maxTs)} ({formatUtcShort(minTs)} –{' '}
          {formatUtcShort(maxTs)})
        </span>
        <span>
          Last {activeMetric} sample: {formatSampleAge(latest.eventTimestamp, referenceNow)}
        </span>
        {outsideRollupWindow && rollupWindowMs !== undefined && (
          <span className="chart-age-warning">
            Older than active {formatRollupWindowLabel(rollupWindowMs)} rollup window
          </span>
        )}
      </div>

      {applicableRules.length > 0 && (
        <div className="chart-footer-meta" data-testid="chart-thresholds">
          {applicableRules.map((rule) => (
            <span key={rule.id} className="metric-chip">
              Threshold: avg {OPERATOR_SYMBOLS[rule.operator]} {formatAxisNumber(rule.threshold)}
              {unitSuffix}
            </span>
          ))}
        </div>
      )}

      {visibleIncidentEvents.length > 0 && (
        <div className="chart-footer-meta" data-testid="chart-incident-markers">
          {visibleIncidentEvents.map((evt) => (
            <span key={evt.key} className="metric-chip">
              {evt.label} · {formatLocalTime(evt.timestamp)} ({formatUtcShort(evt.timestamp)})
            </span>
          ))}
        </div>
      )}

      {visibleMarkers.length > 0 && (
        <div className="chart-footer-meta" data-testid="chart-change-markers">
          {visibleMarkers.map(({ marker }) => (
            <span key={marker.id} className="metric-chip">
              {marker.kind === 'deployment' ? 'Deploy' : 'Config'}: {marker.title}
              {marker.version !== undefined ? ` (${marker.version})` : ''} ·{' '}
              {formatLocalTime(marker.timestamp)} ({formatUtcShort(marker.timestamp)})
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
