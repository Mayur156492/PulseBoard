import { formatServerTimestamp, type HealthReport } from '@pulseboard/shared';

import type { RealtimeConnectionStatus } from '../api/realtime.js';
import { StatusBadge } from './StatusBadge.js';

export type HealthState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly report: HealthReport }
  | { readonly kind: 'error'; readonly message: string };

export interface HealthBannerProps {
  readonly state: HealthState;
  readonly streamStatus?: RealtimeConnectionStatus | null;
  readonly onRefresh: () => void;
  readonly refreshing: boolean;
}

const STREAM_LABELS: Record<RealtimeConnectionStatus, string> = {
  connected: 'Live',
  connecting: 'Connecting',
  reconnecting: 'Reconnecting',
  disconnected: 'Offline',
};

/**
 * Compact header status disclosure combining WebSocket stream status and API
 * diagnostics (version, check timestamp, process checks, manual refresh).
 * Errors and degraded checks are also surfaced inline in the workspace.
 */
export function HealthBanner({
  state,
  streamStatus = null,
  onRefresh,
  refreshing,
}: HealthBannerProps) {
  const hasDegradedCheck =
    state.kind === 'ready' &&
    (state.report.status !== 'ok' || state.report.checks.some((c) => c.status !== 'ok'));

  const dotTone =
    state.kind === 'error'
      ? 'danger'
      : hasDegradedCheck || streamStatus === 'reconnecting' || streamStatus === 'connecting'
        ? 'warn'
        : streamStatus === 'disconnected'
          ? 'neutral'
          : 'ok';

  return (
    <div
      className="status-control"
      aria-label="API health"
      aria-live="polite"
      aria-busy={state.kind === 'loading'}
    >
      <details className="status-disclosure" open={hasDegradedCheck}>
        <summary className="status-trigger" data-testid="health-state">
          <span className="status-dot" data-tone={dotTone} aria-hidden="true" />
          {streamStatus !== null && (
            <span
              className="stream-inline-label"
              data-stream={streamStatus}
              data-testid="stream-status"
            >
              {STREAM_LABELS[streamStatus]}
            </span>
          )}
          {streamStatus !== null && <span aria-hidden="true">·</span>}
          {state.kind === 'loading' && <span>Checking API status…</span>}
          {state.kind === 'error' && <span>API error</span>}
          {state.kind === 'ready' && (
            <span>
              API status: <strong>{state.report.status}</strong>
            </span>
          )}
        </summary>

        <div className="status-popover">
          {state.kind === 'loading' && (
            <p className="status-popover-meta">Checking API status…</p>
          )}
          {state.kind === 'error' && (
            <p className="status-popover-meta">{state.message}</p>
          )}
          {state.kind === 'ready' && (
            <>
              <div className="status-popover-row">
                <StatusBadge status={state.report.status} />
                <span className="status-popover-meta tabular">
                  v{state.report.version} · checked{' '}
                  {formatServerTimestamp(state.report.checkedAt)}
                </span>
              </div>
              <ul className="health-checks">
                {state.report.checks.map((check) => (
                  <li key={check.name}>
                    {check.name}: {check.status}
                    {check.message === undefined ? '' : ` — ${check.message}`}
                  </li>
                ))}
              </ul>
            </>
          )}
          <div className="status-popover-actions">
            <button
              type="button"
              className="btn btn-secondary btn-compact"
              onClick={onRefresh}
              disabled={refreshing}
            >
              {refreshing ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>
        </div>
      </details>
    </div>
  );
}
