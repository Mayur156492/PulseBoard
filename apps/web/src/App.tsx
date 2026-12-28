import type {
  ServerRealtimeMessage,
  ServiceRegistrationResponse,
  ServiceStatus,
} from '@pulseboard/shared';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';

import { describeApiError, type ApiClient } from './api/client.js';
import type {
  RealtimeClient,
  RealtimeConnectionStatus,
  RealtimeHandlers,
} from './api/realtime.js';
import { DependencyGraphPanel } from './components/DependencyGraphPanel.js';
import { HealthBanner, type HealthState } from './components/HealthBanner.js';
import type { IncidentEvidenceRequest } from './components/IncidentDetailCard.js';
import { IncidentsPanel } from './components/IncidentsPanel.js';
import { NotificationsPanel } from './components/NotificationsPanel.js';
import { OverviewMetricsStrip } from './components/OverviewMetricsStrip.js';
import {
  ServiceDetailPanel,
  type ServiceEvidenceTarget,
} from './components/ServiceDetailPanel.js';
import { ServicesPanel, type ServicesLoadState } from './components/ServicesPanel.js';

export interface AppProps {
  /**
   * Injected rather than constructed inside the component so the network layer
   * can be replaced by a fake in tests without module mocking.
   */
  readonly client: ApiClient;
  /**
   * Optional real-time WebSocket connector. Omitted in unit tests that do not
   * exercise live streaming; wired in `main.tsx` for the browser runtime.
   */
  readonly connectRealtime?: (handlers: RealtimeHandlers) => RealtimeClient;
  /** Optional callback to update the in-memory bearer token used by the API/WS clients. */
  readonly onAuthTokenChange?: (token: string | null) => void;
}

const STREAM_STATUS_LABELS: Record<RealtimeConnectionStatus, string> = {
  connected: 'Live',
  connecting: 'Connecting',
  reconnecting: 'Reconnecting',
  disconnected: 'Offline',
};

type ActiveView = 'overview' | 'dependencies' | 'incidents' | 'notifications';
type ThemeMode = 'dark' | 'light';

function readInitialTheme(): ThemeMode {
  if (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: light)').matches
  ) {
    return 'light';
  }
  return 'dark';
}

function mergeService(
  prev: ServicesLoadState,
  service: ServiceRegistrationResponse,
): ServicesLoadState {
  if (prev.kind !== 'ready') {
    return { kind: 'ready', services: [service] };
  }
  const existingIndex = prev.services.findIndex((s) => s.id === service.id);
  if (existingIndex === -1) {
    return { kind: 'ready', services: [...prev.services, service] };
  }
  const updated = prev.services.slice();
  updated[existingIndex] = service;
  return { kind: 'ready', services: updated };
}

export function App({ client, connectRealtime, onAuthTokenChange }: AppProps) {
  const [activeView, setActiveView] = useState<ActiveView>('overview');
  const [theme, setTheme] = useState<ThemeMode>(readInitialTheme);
  const [refreshToken, setRefreshToken] = useState(0);
  const [authRequired, setAuthRequired] = useState(false);
  const [authEnabled, setAuthEnabled] = useState(false);
  const [tokenInput, setTokenInput] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [liveDetailToken, setLiveDetailToken] = useState(0);
  const [liveIncidentsToken, setLiveIncidentsToken] = useState(0);
  const [streamStatus, setStreamStatus] = useState<RealtimeConnectionStatus | null>(
    connectRealtime !== undefined ? 'connecting' : null,
  );
  const prevStreamStatusRef = useRef<RealtimeConnectionStatus | null>(null);
  const [healthState, setHealthState] = useState<HealthState>({ kind: 'loading' });
  const [servicesState, setServicesState] = useState<ServicesLoadState>({ kind: 'loading' });
  const [selectedServiceId, setSelectedServiceId] = useState<string | null>(null);
  const [evidenceTarget, setEvidenceTarget] = useState<ServiceEvidenceTarget | null>(null);
  const evidenceNonceRef = useRef(0);
  const selectedServiceIdRef = useRef<string | null>(null);
  selectedServiceIdRef.current = selectedServiceId;
  const [statusByServiceId, setStatusByServiceId] = useState<Record<string, ServiceStatus>>({});
  const [openIncidentCountByServiceId, setOpenIncidentCountByServiceId] = useState<
    Record<string, number>
  >({});

  useEffect(() => {
    document.documentElement.dataset['theme'] = theme;
  }, [theme]);

  useEffect(() => {
    const controller = new AbortController();
    // Guards against setting state after unmount, which React would otherwise
    // warn about and which would resurrect destroyed state.
    let active = true;

    const loadHealth = async (): Promise<void> => {
      try {
        const report = await client.getHealth(controller.signal);
        if (active) setHealthState({ kind: 'ready', report });
      } catch (error) {
        if (!active || controller.signal.aborted) return;
        setHealthState({ kind: 'error', message: describeApiError(error) });
      }
    };

    const loadServices = async (): Promise<void> => {
      try {
        const authStatus = await client.getAuthStatus(controller.signal);
        if (!active) return;
        setAuthEnabled(authStatus.authEnabled);
        if (authStatus.authEnabled && !authStatus.authenticated) {
          setAuthRequired(true);
          return;
        }
        setAuthRequired(false);

        const [result, graphResult] = await Promise.all([
          client.listServices(controller.signal),
          client.getDependencyGraph(controller.signal).catch(() => null),
        ]);
        if (!active) return;
        setServicesState({ kind: 'ready', services: result.services });
        setSelectedServiceId((current) => {
          if (current !== null && result.services.some((s) => s.id === current)) {
            return current;
          }
          return result.services[0]?.id ?? null;
        });

        if (graphResult !== null && graphResult.nodes.length > 0) {
          const nextStatuses: Record<string, ServiceStatus> = {};
          const nextCounts: Record<string, number> = {};
          for (const node of graphResult.nodes) {
            nextStatuses[node.id] = node.status;
            if (node.openIncidentCount > 0) {
              nextCounts[node.id] = node.openIncidentCount;
            }
          }
          setStatusByServiceId(nextStatuses);
          setOpenIncidentCountByServiceId(nextCounts);
        } else {
          // Fallback when graph nodes are absent (e.g. unit test mocks): ensure
          // every listed service has an explicit status entry.
          setStatusByServiceId((prev) => {
            const next: Record<string, ServiceStatus> = { ...prev };
            for (const svc of result.services) {
              if (next[svc.id] === undefined) {
                next[svc.id] = 'unknown';
              }
            }
            return next;
          });
          try {
            const openResult = await client.listIncidents(
              { status: 'open', limit: 100 },
              controller.signal,
            );
            if (!active) return;
            const counts: Record<string, number> = {};
            for (const incident of openResult.incidents) {
              counts[incident.serviceId] = (counts[incident.serviceId] ?? 0) + 1;
            }
            setOpenIncidentCountByServiceId(counts);
          } catch {
            // Non-blocking fallback summary count.
          }
        }
      } catch (error) {
        if (!active || controller.signal.aborted) return;
        setServicesState({ kind: 'error', message: describeApiError(error) });
      }
    };

    void loadHealth();
    void loadServices();

    return () => {
      active = false;
      controller.abort();
    };
  }, [client, refreshToken]);

  useEffect(() => {
    if (connectRealtime === undefined || authRequired) return;
    let active = true;

    const handleMessage = (message: ServerRealtimeMessage): void => {
      if (!active) return;

      switch (message.type) {
        case 'service.registered': {
          const { service } = message;
          setServicesState((prev) => mergeService(prev, service));
          setSelectedServiceId((current) => current ?? service.id);
          setStatusByServiceId((prev) =>
            prev[service.id] !== undefined ? prev : { ...prev, [service.id]: 'unknown' },
          );
          break;
        }
        case 'service.heartbeat': {
          const { heartbeat } = message;
          setStatusByServiceId((prev) => ({
            ...prev,
            [heartbeat.serviceId]: heartbeat.status,
          }));
          if (selectedServiceIdRef.current === heartbeat.serviceId) {
            setLiveDetailToken((t) => t + 1);
          }
          break;
        }
        case 'measurement.created': {
          if (selectedServiceIdRef.current === message.measurement.serviceId) {
            setLiveDetailToken((t) => t + 1);
          }
          break;
        }
        case 'incident.opened': {
          const { incident } = message;
          // Keep heartbeat liveness and metric-threshold incidents separate:
          // only a SERVICE_STALE incident indicates stale heartbeat status.
          if (incident.incidentType === 'SERVICE_STALE') {
            setStatusByServiceId((prev) => ({ ...prev, [incident.serviceId]: 'stale' }));
          }
          setOpenIncidentCountByServiceId((prev) => ({
            ...prev,
            [incident.serviceId]: (prev[incident.serviceId] ?? 0) + 1,
          }));
          setLiveIncidentsToken((t) => t + 1);
          if (selectedServiceIdRef.current === incident.serviceId) {
            setLiveDetailToken((t) => t + 1);
          }
          break;
        }
        case 'incident.resolved': {
          const { incident } = message;
          setOpenIncidentCountByServiceId((prev) => {
            const current = prev[incident.serviceId] ?? 0;
            return {
              ...prev,
              [incident.serviceId]: Math.max(0, current - 1),
            };
          });
          setLiveIncidentsToken((t) => t + 1);
          if (selectedServiceIdRef.current === incident.serviceId) {
            setLiveDetailToken((t) => t + 1);
          }
          break;
        }
        case 'connected':
        case 'pong':
        case 'error':
          break;
      }
    };

    const realtime = connectRealtime({
      onMessage: handleMessage,
      onStatusChange: (status) => {
        if (!active) return;
        const previous = prevStreamStatusRef.current;
        prevStreamStatusRef.current = status;
        setStreamStatus(status);
        // Reconcile overview with the server after a WebSocket reconnect so
        // any transitions missed while disconnected are recovered.
        if (status === 'connected' && previous === 'reconnecting') {
          setRefreshToken((t) => t + 1);
        }
      },
    });

    return () => {
      active = false;
      realtime.close();
    };
  }, [connectRealtime, authRequired]);

  const serviceNameById = useMemo(() => {
    const map: Record<string, string> = {};
    if (servicesState.kind === 'ready') {
      for (const service of servicesState.services) {
        map[service.id] = service.name;
      }
    }
    return map;
  }, [servicesState]);

  const totalOpenIncidents = useMemo(
    () =>
      Object.values(openIncidentCountByServiceId).reduce((sum, count) => sum + count, 0),
    [openIncidentCountByServiceId],
  );

  const handleStatusObserved = useCallback((serviceId: string, status: ServiceStatus) => {
    setStatusByServiceId((prev) => {
      if (prev[serviceId] === status) return prev;
      return { ...prev, [serviceId]: status };
    });
  }, []);

  const handleServiceCreated = useCallback((service: ServiceRegistrationResponse) => {
    setServicesState((prev) => mergeService(prev, service));
    setSelectedServiceId(service.id);
    setStatusByServiceId((prev) =>
      prev[service.id] !== undefined ? prev : { ...prev, [service.id]: 'unknown' },
    );
  }, []);

  const handleRefresh = useCallback(() => {
    setRefreshToken((token) => token + 1);
  }, []);

  const handleInspectService = useCallback((serviceId: string) => {
    setSelectedServiceId(serviceId);
    setEvidenceTarget(null);
    setActiveView('overview');
  }, []);

  const handleInspectEvidence = useCallback((request: IncidentEvidenceRequest) => {
    evidenceNonceRef.current += 1;
    setSelectedServiceId(request.serviceId);
    setEvidenceTarget({ ...request, nonce: evidenceNonceRef.current });
    setActiveView('overview');
  }, []);

  const handleEvidenceTargetHandled = useCallback(() => {
    setEvidenceTarget(null);
  }, []);

  const handleSignIn = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const trimmed = tokenInput.trim();
    if (trimmed.length === 0) {
      setAuthError('Enter your operator token.');
      return;
    }

    setSigningIn(true);
    setAuthError(null);
    onAuthTokenChange?.(trimmed);
    try {
      const status = await client.getAuthStatus();
      if (!status.authenticated || status.role !== 'operator') {
        onAuthTokenChange?.(null);
        setAuthError('Invalid operator token.');
        return;
      }
      setTokenInput('');
      setAuthRequired(false);
      setRefreshToken((t) => t + 1);
    } catch (error) {
      onAuthTokenChange?.(null);
      setAuthError(describeApiError(error));
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = (): void => {
    onAuthTokenChange?.(null);
    setAuthRequired(true);
    setServicesState({ kind: 'loading' });
  };

  const isRefreshing = healthState.kind === 'loading' || servicesState.kind === 'loading';

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>

      <header className="top-bar">
        <div className="brand-block">
          <div className="brand-title-row">
            <span className="brand-mark" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
                <rect x="2" y="2" width="20" height="20" rx="6" stroke="currentColor" strokeWidth="1.75" opacity="0.35" />
                <path
                  d="M4.5 12.5H8.5L10.5 7.5L13.5 16.5L15.5 12.5H19.5"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
            <h1>PulseBoard</h1>
            {streamStatus !== null && (
              <span
                className="stream-badge"
                data-stream={streamStatus}
                data-testid="stream-status"
                aria-live="polite"
              >
                <span className="stream-dot" aria-hidden="true" />
                <span>{STREAM_STATUS_LABELS[streamStatus]}</span>
              </span>
            )}
          </div>
          <p className="brand-tagline">Real-time observability &amp; incident intelligence.</p>
        </div>

        <nav className="primary-nav" aria-label="Primary">
          <div className="nav-segmented">
            <button
              type="button"
              className="nav-tab"
              aria-pressed={activeView === 'overview'}
              onClick={() => setActiveView('overview')}
            >
              Overview
            </button>
            <button
              type="button"
              className="nav-tab"
              aria-pressed={activeView === 'dependencies'}
              onClick={() => setActiveView('dependencies')}
            >
              Dependencies
            </button>
            <button
              type="button"
              className="nav-tab"
              aria-pressed={activeView === 'incidents'}
              onClick={() => setActiveView('incidents')}
            >
              <span>Incidents</span>
              {totalOpenIncidents > 0 && (
                <span className="nav-count tabular" aria-label={`${String(totalOpenIncidents)} open`}>
                  {totalOpenIncidents}
                </span>
              )}
            </button>
            <button
              type="button"
              className="nav-tab"
              aria-pressed={activeView === 'notifications'}
              onClick={() => setActiveView('notifications')}
            >
              Notifications
            </button>
          </div>
          <button
            type="button"
            className="btn btn-secondary theme-toggle-btn"
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            onClick={() => setTheme((current) => (current === 'dark' ? 'light' : 'dark'))}
          >
            {theme === 'dark' ? 'Light theme' : 'Dark theme'}
          </button>
          {authEnabled && !authRequired && (
            <button type="button" className="btn btn-ghost" onClick={handleSignOut}>
              Sign out
            </button>
          )}
        </nav>
      </header>

      <main id="main-content" className="workspace">
        <HealthBanner
          state={healthState}
          onRefresh={handleRefresh}
          refreshing={isRefreshing}
        />

        {authRequired ? (
          <section className="panel" aria-labelledby="signin-heading">
            <h2 id="signin-heading">Operator sign in</h2>
            <p className="panel-subtitle">
              Authentication is enabled on this PulseBoard server. Enter your operator bearer token
              to continue.
            </p>
            <form className="register-form" onSubmit={(e) => void handleSignIn(e)} noValidate>
              <div className="form-field">
                <label htmlFor="operator-token-input">Operator token</label>
                <input
                  id="operator-token-input"
                  type={showToken ? 'text' : 'password'}
                  autoComplete="off"
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  placeholder="Enter operator bearer token"
                  aria-invalid={authError !== null}
                />
              </div>
              {authError !== null && (
                <p role="alert" className="form-error">
                  {authError}
                </p>
              )}
              <div className="form-actions" style={{ gap: '0.5rem' }}>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => setShowToken((v) => !v)}
                >
                  {showToken ? 'Hide token' : 'Show token'}
                </button>
                <button type="submit" className="btn btn-primary" disabled={signingIn}>
                  {signingIn ? 'Signing in…' : 'Sign in'}
                </button>
              </div>
            </form>
          </section>
        ) : activeView === 'overview' ? (
          <>
            <OverviewMetricsStrip
              services={servicesState.kind === 'ready' ? servicesState.services : []}
              statusByServiceId={statusByServiceId}
              totalOpenIncidents={totalOpenIncidents}
              onOpenIncidentsClick={() => setActiveView('incidents')}
            />
            <div className="overview-grid">
              <ServicesPanel
                client={client}
                state={servicesState}
                selectedServiceId={selectedServiceId}
                statusByServiceId={statusByServiceId}
                openIncidentCountByServiceId={openIncidentCountByServiceId}
                onSelectService={setSelectedServiceId}
                onServiceCreated={handleServiceCreated}
              />
              <ServiceDetailPanel
                client={client}
                serviceId={selectedServiceId}
                refreshToken={refreshToken + liveDetailToken}
                authEnabled={authEnabled}
                evidenceTarget={evidenceTarget}
                onEvidenceTargetHandled={handleEvidenceTargetHandled}
                onStatusObserved={handleStatusObserved}
                onHeartbeatSent={handleRefresh}
                onSelectService={setSelectedServiceId}
              />
            </div>
          </>
        ) : activeView === 'dependencies' ? (
          <DependencyGraphPanel
            client={client}
            refreshToken={refreshToken + liveIncidentsToken}
            onInspectService={handleInspectService}
          />
        ) : activeView === 'incidents' ? (
          <IncidentsPanel
            client={client}
            refreshToken={refreshToken + liveIncidentsToken}
            serviceNameById={serviceNameById}
            onInspectService={handleInspectService}
            onInspectEvidence={handleInspectEvidence}
          />
        ) : (
          <NotificationsPanel
            client={client}
            refreshToken={refreshToken + liveIncidentsToken}
            serviceNameById={serviceNameById}
          />
        )}
      </main>
    </div>
  );
}
