import { formatServerTimestamp, type MeasurementResponse } from '@pulseboard/shared';
import { useMemo, useState } from 'react';

export interface MetricChartProps {
  readonly measurements: readonly MeasurementResponse[];
}

const CHART_WIDTH = 640;
const CHART_HEIGHT = 180;
const PAD_LEFT = 52;
const PAD_RIGHT = 16;
const PAD_TOP = 16;
const PAD_BOTTOM = 28;

function formatAxisNumber(value: number): string {
  if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

/**
 * Zero-dependency, accessible SVG time-series chart for live & historical
 * service measurements.
 */
export function MetricChart({ measurements }: MetricChartProps) {
  const metricNames = useMemo(() => {
    const set = new Set<string>();
    for (const m of measurements) {
      set.add(m.metric);
    }
    return [...set].sort();
  }, [measurements]);

  const [selectedMetric, setSelectedMetric] = useState<string | null>(null);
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

  const latest = series[series.length - 1]!;

  return (
    <div className="metric-chart-card">
      <div className="metric-chart-header">
        <div className="metric-chart-meta">
          <span className="mono-cell">{activeMetric}</span>
          <span className="metric-chart-stat tabular">
            Latest: <strong>{formatAxisNumber(latest.value)}</strong> ({series.length} pts)
          </span>
        </div>

        {metricNames.length > 1 && (
          <div className="filter-group" role="group" aria-label="Select chart metric">
            {metricNames.map((name) => (
              <button
                key={name}
                type="button"
                className="btn btn-filter"
                aria-pressed={activeMetric === name}
                onClick={() => setSelectedMetric(name)}
              >
                {name}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="chart-well">
        <svg
          className="metric-svg"
          viewBox={`0 0 ${String(CHART_WIDTH)} ${String(CHART_HEIGHT)}`}
          role="img"
          aria-label={`Time-series chart for ${activeMetric}: ${String(series.length)} points, min ${formatAxisNumber(minVal)}, max ${formatAxisNumber(maxVal)}, latest ${formatAxisNumber(latest.value)}`}
        >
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
          <text
            x={PAD_LEFT - 8}
            y={PAD_TOP + plotHeight + 4}
            textAnchor="end"
            className="chart-axis-label"
          >
            {formatAxisNumber(minVal)}
          </text>

          {/* Area fill & series line */}
          {areaPath.length > 0 && <path d={areaPath} className="chart-area" />}
          {points.length > 1 && <path d={linePath} className="chart-line" />}

          {/* Data points */}
          {points.map(({ x, y, sample }) => (
            <circle key={sample.id} cx={x} cy={y} r="3.2" className="chart-point">
              <title>
                {`${sample.metric}: ${String(sample.value)} at ${formatServerTimestamp(sample.eventTimestamp)}`}
              </title>
            </circle>
          ))}

          {/* X-axis start / end timestamps */}
          <text x={PAD_LEFT} y={CHART_HEIGHT - 6} textAnchor="start" className="chart-axis-label">
            {formatServerTimestamp(minTs).slice(11, 19)}
          </text>
          <text
            x={CHART_WIDTH - PAD_RIGHT}
            y={CHART_HEIGHT - 6}
            textAnchor="end"
            className="chart-axis-label"
          >
            {formatServerTimestamp(maxTs).slice(11, 19)}
          </text>
        </svg>
      </div>
    </div>
  );
}
