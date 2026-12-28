import {
  formatServerTimestamp,
  type ChangeMarkerResponse,
  type MeasurementResponse,
} from '@pulseboard/shared';
import { useId, useMemo, useState } from 'react';

/**
 * Explicit cutoff for distinguishing live telemetry from historical/stored
 * telemetry across the service detail banner and chart.
 */
export const LIVE_TELEMETRY_FRESHNESS_MS = 60_000;

export interface MetricChartProps {
  readonly measurements: readonly MeasurementResponse[];
  readonly markers?: readonly ChangeMarkerResponse[];
  readonly rollupWindowMs?: number;
  readonly nowMs?: number;
  readonly selectedMetric?: string | null;
  readonly onSelectMetric?: (metric: string) => void;
  readonly onCreateRuleForMetric?: (metric: string) => void;
}

const CHART_WIDTH = 640;
const CHART_HEIGHT = 196;
const PAD_LEFT = 54;
const PAD_RIGHT = 18;
const PAD_TOP = 18;
const PAD_BOTTOM = 30;

function formatAxisNumber(value: number): string {
  if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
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
 * Zero-dependency, accessible SVG time-series chart with gradient area fill,
 * mid-range reference tick, and interactive point inspection.
 */
export function MetricChart({
  measurements,
  markers = [],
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

  const values = series.map((p) => p.value);
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const midVal = (minVal + maxVal) / 2;
  const valueSpan = maxVal - minVal === 0 ? 1 : maxVal - minVal;

  const minTs = series[0]!.eventTimestamp;
  const maxTs = series[series.length - 1]!.eventTimestamp;
  const tsSpan = maxTs - minTs === 0 ? 1 : maxTs - minTs;

  const plotWidth = CHART_WIDTH - PAD_LEFT - PAD_RIGHT;
  const plotHeight = CHART_HEIGHT - PAD_TOP - PAD_BOTTOM;

  const points = series.map((sample, index) => {
    const xRatio =
      series.length === 1
        ? 0.5
        : maxTs === minTs
          ? index / (series.length - 1)
          : (sample.eventTimestamp - minTs) / tsSpan;
    const yRatio = maxVal === minVal ? 0.5 : (sample.value - minVal) / valueSpan;
    const x = PAD_LEFT + xRatio * plotWidth;
    const y = PAD_TOP + (1 - yRatio) * plotHeight;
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

  const visibleMarkers = markers
    .filter((m) => m.timestamp >= minTs && m.timestamp <= maxTs)
    .map((marker) => {
      const xRatio = maxTs === minTs ? 0.5 : (marker.timestamp - minTs) / tsSpan;
      const x = PAD_LEFT + xRatio * plotWidth;
      return { marker, x };
    });

  return (
    <div className="metric-chart-card">
      <div className="metric-chart-header">
        <div className="metric-chart-meta">
          <span className="metric-chip mono-cell">{activeMetric}</span>
          <span className="metric-chart-stat tabular">
            {focusedPoint !== null ? 'Selected' : 'Latest'}:{' '}
            <strong>{formatAxisNumber(readoutSample.value)}</strong>
            <span className="metric-chart-time">
              {' '}
              at {formatServerTimestamp(readoutSample.eventTimestamp).slice(11, 19)} UTC
            </span>
            <span className="metric-chart-count"> ({series.length} pts)</span>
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
          aria-label={`Time-series chart for ${activeMetric}: ${String(series.length)} points, min ${formatAxisNumber(minVal)}, max ${formatAxisNumber(maxVal)}, latest ${formatAxisNumber(latest.value)}`}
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
          <line
            x1={PAD_LEFT}
            y1={PAD_TOP + plotHeight / 2}
            x2={CHART_WIDTH - PAD_RIGHT}
            y2={PAD_TOP + plotHeight / 2}
            className="chart-grid-line"
          />
          <line
            x1={PAD_LEFT}
            y1={PAD_TOP + plotHeight}
            x2={CHART_WIDTH - PAD_RIGHT}
            y2={PAD_TOP + plotHeight}
            className="chart-grid-line"
          />

          {/* Y-axis labels */}
          <text x={PAD_LEFT - 8} y={PAD_TOP + 4} textAnchor="end" className="chart-axis-label">
            {formatAxisNumber(maxVal)}
          </text>
          {maxVal !== minVal && (
            <text
              x={PAD_LEFT - 8}
              y={PAD_TOP + plotHeight / 2 + 4}
              textAnchor="end"
              className="chart-axis-label"
            >
              {formatAxisNumber(midVal)}
            </text>
          )}
          <text
            x={PAD_LEFT - 8}
            y={PAD_TOP + plotHeight + 4}
            textAnchor="end"
            className="chart-axis-label"
          >
            {formatAxisNumber(minVal)}
          </text>

          {/* Gradient area fill & series line */}
          {areaPath.length > 0 && <path d={areaPath} fill={`url(#${gradientId})`} />}
          {points.length > 1 && <path d={linePath} className="chart-line" />}

          {/* Deployment and configuration change markers within the visible time range */}
          {visibleMarkers.map(({ marker, x }) => (
            <g key={marker.id} className="chart-change-marker">
              <line
                x1={x}
                y1={PAD_TOP}
                x2={x}
                y2={PAD_TOP + plotHeight}
                stroke="var(--warn)"
                strokeWidth="1.5"
                strokeDasharray="4 3"
              />
              <polygon
                points={`${x.toFixed(1)},${String(PAD_TOP - 4)} ${(x + 4.5).toFixed(1)},${String(PAD_TOP + 1)} ${x.toFixed(1)},${String(PAD_TOP + 6)} ${(x - 4.5).toFixed(1)},${String(PAD_TOP + 1)}`}
                fill="var(--warn)"
              >
                <title>
                  {`${marker.kind === 'deployment' ? 'Deployment' : 'Config change'}: ${marker.title}${marker.version !== undefined ? ` (${marker.version})` : ''} at ${formatServerTimestamp(marker.timestamp)}`}
                </title>
              </polygon>
            </g>
          ))}

          {/* Vertical crosshair on hovered point */}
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

          {/* Data points */}
          {points.map(({ x, y, sample }) => {
            const isHovered = hoveredId === sample.id;
            return (
              <circle
                key={sample.id}
                cx={x}
                cy={y}
                r={isHovered ? 5 : 3.4}
                className="chart-point"
                onMouseEnter={() => setHoveredId(sample.id)}
              >
                <title>
                  {`${sample.metric}: ${String(sample.value)} at ${formatServerTimestamp(sample.eventTimestamp)}`}
                </title>
              </circle>
            );
          })}

          {/* X-axis start / end timestamps */}
          <text x={PAD_LEFT} y={CHART_HEIGHT - 8} textAnchor="start" className="chart-axis-label">
            {formatServerTimestamp(minTs).slice(11, 19)}
          </text>
          <text
            x={CHART_WIDTH - PAD_RIGHT}
            y={CHART_HEIGHT - 8}
            textAnchor="end"
            className="chart-axis-label"
          >
            {formatServerTimestamp(maxTs).slice(11, 19)}
          </text>
        </svg>
      </div>

      <div className="chart-footer-meta tabular">
        <span>
          Range: {formatServerTimestamp(minTs).slice(11, 19)} –{' '}
          {formatServerTimestamp(maxTs).slice(11, 19)} UTC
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

      {visibleMarkers.length > 0 && (
        <div className="chart-footer-meta" data-testid="chart-change-markers">
          {visibleMarkers.map(({ marker }) => (
            <span key={marker.id} className="metric-chip">
              {marker.kind === 'deployment' ? 'Deploy' : 'Config'}: {marker.title}
              {marker.version !== undefined ? ` (${marker.version})` : ''} ·{' '}
              {formatServerTimestamp(marker.timestamp).slice(11, 19)} UTC
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
