import { formatServerTimestamp, type HealthReport } from '@pulseboard/shared';

import { StatusBadge } from './StatusBadge.js';

export type HealthState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly report: HealthReport }
  | { readonly kind: 'error'; readonly message: string };

export interface HealthBannerProps {
  readonly state: HealthState;
  readonly onRefresh: () => void;
  readonly refreshing: boolean;
}

export function HealthBanner({ state, onRefresh, refreshing }: HealthBannerProps) {
  const hasDegradedCheck =
    state.kind === 'ready' &&
    (state.report.status !== 'ok' || state.report.checks.some((c) => c.status !== 'ok'));

  return (
    <section
      className="health-banner health-banner-compact"
      aria-label="API health"
      aria-live="polite"
      aria-busy={state.kind === 'loading'}
    >
      <div className="health-banner-body">
        {state.kind === 'loading' && (
          <p data-testid="health-state" className="health-summary">
            Checking API status…
          </p>
        )}

        {state.kind === 'error' && (
          <p data-testid="health-state" role="alert" className="health-summary">
            {state.message}
          </p>
        )}

        {state.kind === 'ready' && (
          <div data-testid="health-state" className="health-ready-compact">
            <div className="health-summary-row">
              <StatusBadge status={state.report.status} />
              <span className="health-summary">
                API status: <strong>{state.report.status}</strong>
              </span>
              <details className="health-details" open={hasDegradedCheck}>
                <summary className="health-details-toggle">System details</summary>
                <div className="health-details-body">
                  <p className="health-meta tabular">
                    version {state.report.version}, checked{' '}
                    {formatServerTimestamp(state.report.checkedAt)}
                  </p>
                  <ul className="health-checks">
                    {state.report.checks.map((check) => (
                      <li key={check.name}>
                        {check.name}: {check.status}
                        {check.message === undefined ? '' : ` — ${check.message}`}
                      </li>
                    ))}
                  </ul>
                </div>
              </details>
            </div>
          </div>
        )}
      </div>

      <button
        type="button"
        className="btn btn-secondary btn-compact"
        onClick={onRefresh}
        disabled={refreshing}
      >
        {refreshing ? 'Refreshing…' : 'Refresh'}
      </button>
    </section>
  );
}
