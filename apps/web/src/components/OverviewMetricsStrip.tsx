import type { ServiceRegistrationResponse, ServiceStatus } from '@pulseboard/shared';

export interface OverviewMetricsStripProps {
  readonly services: readonly ServiceRegistrationResponse[];
  readonly statusByServiceId: Readonly<Record<string, ServiceStatus>>;
  readonly totalOpenIncidents: number;
  readonly onOpenIncidentsClick: () => void;
}

/**
 * Compact single-line fleet summary replacing the 5-card KPI strip.
 * Keeps heartbeat liveness counts explicitly separate from incident counts.
 */
export function OverviewMetricsStrip({
  services,
  statusByServiceId,
  totalOpenIncidents,
  onOpenIncidentsClick,
}: OverviewMetricsStripProps) {
  if (services.length === 0) {
    return null;
  }

  let healthyCount = 0;
  let staleCount = 0;
  let awaitingCount = 0;

  for (const service of services) {
    const status = statusByServiceId[service.id] ?? 'unknown';
    if (status === 'healthy') {
      healthyCount += 1;
    } else if (status === 'stale') {
      staleCount += 1;
    } else {
      awaitingCount += 1;
    }
  }

  const total = services.length;
  const healthyPct = total > 0 ? Math.round((healthyCount / total) * 100) : 0;
  const ringCircumference = 2 * Math.PI * 16;
  const ringOffset = ringCircumference * (1 - healthyPct / 100);

  return (
    <section className="corbel-kpi-grid" aria-label="System summary">
      {/* Card 1: Obsidian hero stat card */}
      <div className="corbel-stat-card corbel-stat-obsidian">
        <div className="corbel-stat-top">
          <span className="corbel-stat-label">Monitored fleet</span>
        </div>
        <div className="corbel-stat-body">
          <div>
            <div className="corbel-stat-value tabular">
              <strong>{total}</strong>{' '}
              <span className="corbel-stat-unit">{total === 1 ? 'service' : 'services'}</span>
            </div>
            <div className="corbel-stat-meta">
              <span className="corbel-delta-pill" data-tone="ok">
                {healthyPct}% live
              </span>
              <span className="corbel-stat-caption">Heartbeat coverage</span>
            </div>
          </div>
          <svg className="corbel-mini-bars" width="44" height="36" viewBox="0 0 44 36" aria-hidden="true">
            <rect x="2" y="16" width="10" height="20" rx="4" fill="currentColor" opacity="0.32" />
            <rect x="17" y="10" width="10" height="26" rx="4" fill="currentColor" opacity="0.58" />
            <rect x="32" y="3" width="10" height="33" rx="4" fill="currentColor" />
          </svg>
        </div>
      </div>

      {/* Card 2: Pure white stat card */}
      <div className="corbel-stat-card corbel-stat-white">
        <div className="corbel-stat-top">
          <span className="corbel-stat-label">Healthy heartbeats</span>
        </div>
        <div className="corbel-stat-body">
          <div>
            <div className="corbel-stat-value tabular" data-tone={healthyCount > 0 ? 'ok' : 'neutral'}>
              <strong>{healthyCount}</strong>{' '}
              <span className="corbel-stat-unit">healthy</span>
            </div>
            <div className="corbel-stat-meta">
              <span className="corbel-delta-pill" data-tone={healthyCount > 0 ? 'ok' : 'neutral'}>
                Active
              </span>
              <span className="corbel-stat-caption">Reporting on time</span>
            </div>
          </div>
          <svg className="corbel-mini-spark" width="60" height="32" viewBox="0 0 60 32" fill="none" aria-hidden="true">
            <path
              d="M2 24 L14 26 L26 14 L38 18 L56 6"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <circle cx="56" cy="6" r="3" fill="currentColor" />
          </svg>
        </div>
      </div>

      {/* Card 3: Warm mist stat card */}
      <div className="corbel-stat-card corbel-stat-mist">
        <div className="corbel-stat-top">
          <span className="corbel-stat-label">Heartbeat attention</span>
        </div>
        <div className="corbel-stat-body">
          <div>
            <div className="corbel-stat-value tabular" data-tone={staleCount > 0 ? 'warn' : 'neutral'}>
              <strong>{staleCount}</strong>{' '}
              <span className="corbel-stat-unit">stale</span>
            </div>
            <div className="corbel-stat-meta">
              <span className="corbel-delta-pill" data-tone={awaitingCount > 0 ? 'neutral' : 'ok'}>
                <strong>{awaitingCount}</strong> awaiting
              </span>
              <span className="corbel-stat-caption">Not yet seen</span>
            </div>
          </div>
          <svg className="corbel-mini-ring" width="42" height="42" viewBox="0 0 42 42" aria-hidden="true">
            <circle cx="21" cy="21" r="16" fill="none" stroke="currentColor" strokeOpacity="0.14" strokeWidth="4" />
            <circle
              cx="21"
              cy="21"
              r="16"
              fill="none"
              stroke="currentColor"
              strokeWidth="4"
              strokeLinecap="round"
              strokeDasharray={ringCircumference}
              strokeDashoffset={ringOffset}
              transform="rotate(-90 21 21)"
            />
            <text x="21" y="24.5" textAnchor="middle" fontSize="9.5" fontWeight="700" fill="currentColor">
              {healthyPct}%
            </text>
          </svg>
        </div>
      </div>

      {/* Card 4: Warm stone clickable incidents card */}
      <button
        type="button"
        className="corbel-stat-card corbel-stat-stone fleet-incidents-btn"
        data-tone={totalOpenIncidents > 0 ? 'danger' : 'neutral'}
        onClick={onOpenIncidentsClick}
      >
        <div className="corbel-stat-top">
          <span className="corbel-stat-label">Incident queue</span>
        </div>
        <div className="corbel-stat-body">
          <div>
            <div className="corbel-stat-value tabular">
              <strong>{totalOpenIncidents}</strong>{' '}
              <span className="corbel-stat-unit">
                {totalOpenIncidents === 1 ? 'open incident' : 'open incidents'}
              </span>
            </div>
            <div className="corbel-stat-meta">
              <span className="corbel-delta-pill" data-tone={totalOpenIncidents > 0 ? 'danger' : 'ok'}>
                {totalOpenIncidents > 0 ? 'Triage now' : 'All clear'}
              </span>
              <span className="corbel-stat-caption">Inspect history →</span>
            </div>
          </div>
          <svg className="corbel-mini-hist" width="52" height="32" viewBox="0 0 52 32" aria-hidden="true">
            <rect x="2" y="18" width="5" height="14" rx="2" fill="currentColor" opacity="0.25" />
            <rect x="11" y="14" width="5" height="18" rx="2" fill="currentColor" opacity="0.35" />
            <rect x="20" y="10" width="5" height="22" rx="2" fill="currentColor" opacity="0.45" />
            <rect x="29" y="16" width="5" height="16" rx="2" fill="currentColor" opacity="0.35" />
            <rect x="38" y="6" width="5" height="26" rx="2" fill="currentColor" opacity="0.7" />
            <rect x="47" y="12" width="5" height="20" rx="2" fill="currentColor" opacity="0.45" />
          </svg>
        </div>
      </button>
    </section>
  );
}
