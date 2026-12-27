import type {
  ServerRealtimeMessage,
  ServiceRegistrationResponse,
  ServiceStatus,
} from '@pulseboard/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { describeApiError, type ApiClient } from './api/client.js';
import type {
  RealtimeClient,
  RealtimeConnectionStatus,
  RealtimeHandlers,
} from './api/realtime.js';
import { DependencyGraphPanel } from './components/DependencyGraphPanel.js';
import { HealthBanner, type HealthState } from './components/HealthBanner.js';
import { IncidentsPanel } from './components/IncidentsPanel.js';
import { ServiceDetailPanel } from './components/ServiceDetailPanel.js';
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
}

const STREAM_STATUS_LABELS: Record<RealtimeConnectionStatus, string> = {
  connected: 'Live',
  connecting: 'Connecting',
  reconnecting: 'Reconnecting',
  disconnected: 'Offline',
};

type ActiveView = 'overview' | 'dependencies' | 'incidents';

export function App({ client, connectRealtime }: AppProps) {
  const [activeView, setActiveView] = useState<ActiveView>('overview');
  const [refreshToken, setRefreshToken] = useState(0);
  const [liveDetailToken, setLiveDetailToken] = useState(0);
  const [liveIncidentsToken, setLiveIncidentsToken] = useState(0);
  const [streamStatus, setStreamStatus] = useState<RealtimeConnectionStatus | null>(
    connectRealtime !== undefined ? 'connecting' : null,
  );
  const [healthState, setHealthState] = useState<HealthState>({ kind: 'loading' });
  const [servicesState, setServicesState] = useState<ServicesLoadState>({ kind: 'loading' });
  const [selectedServiceId, setSelectedServiceId] = useState<string | null>(null);
  const selectedServiceIdRef = useRef<string | null>(null);
  selectedServiceIdRef.current = selectedServiceId;
  const [statusByServiceId, setStatusByServiceId] = useState<Record<string, ServiceStatus>>({});
  const [openIncidentCountByServiceId, setOpenIncidentCountByServiceId] = useState<
    Record<string, number>
  >({});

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
        const result = await client.listServices(controller.signal);
        if (!active) return;
        setServicesState({ kind: 'ready', services: result.services });
        setSelectedServiceId((current) => {
          if (current !== null && result.services.some((s) => s.id === current)) {
            return current;
          }
          return result.services[0]?.id ?? null;
        });
      } catch (error) {
        if (!active || controller.signal.aborted) return;
        setServicesState({ kind: 'error', message: describeApiError(error) });
      }
    };

    const loadOpenIncidentsSummary = async (): Promise<void> => {
      try {
        const result = await client.listIncidents(
          { status: 'open', limit: 100 },
          controller.signal,
        );
        if (!active) return;
        const counts: Record<string, number> = {};
        for (const incident of result.incidents) {
          counts[incident.serviceId] = (counts[incident.serviceId] ?? 0) + 1;
        }
        setOpenIncidentCountByServiceId(counts);
      } catch {
        // Non-blocking summary count; the Incidents view surfaces its own errors.
      }
    };

    void loadHealth();
    void loadServices();
    void loadOpenIncidentsSummary();

    return () => {
      active = false;
      controller.abort();
    };
  }, [client, refreshToken]);

  useEffect(() => {
    if (connectRealtime === undefined) return;
    let active = true;

    const handleMessage = (message: ServerRealtimeMessage): void => {
      if (!active) return;

      switch (message.type) {
        case 'service.registered': {
          const { service } = message;
          setServicesState((prev) => {
            if (prev.kind !== 'ready') {
              return { kind: 'ready', services: [service] };
            }
            if (prev.services.some((s) => s.id === service.id)) {
              return prev;
            }
            return { kind: 'ready', services: [...prev.services, service] };
          });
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
          setStatusByServiceId((prev) => ({ ...prev, [incident.serviceId]: 'stale' }));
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
        if (active) setStreamStatus(status);
      },
    });

    return () => {
      active = false;
      realtime.close();
    };
  }, [connectRealtime]);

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
    setServicesState((prev) => {
      if (prev.kind !== 'ready') {
        return { kind: 'ready', services: [service] };
      }
      return { kind: 'ready', services: [...prev.services, service] };
    });
    setSelectedServiceId(service.id);
    setStatusByServiceId((prev) => ({ ...prev, [service.id]: 'unknown' }));
  }, []);

  const handleRefresh = useCallback(() => {
    setRefreshToken((token) => token + 1);
  }, []);

  const handleInspectService = useCallback((serviceId: string) => {
    setSelectedServiceId(serviceId);
    setActiveView('overview');
  }, []);

  const isRefreshing = healthState.kind === 'loading' || servicesState.kind === 'loading';

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>

      <header className="top-bar">
        <div className="brand-block">
          <div className="brand-title-row">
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
        </nav>
      </header>

      <main id="main-content" className="workspace">
        <HealthBanner
          state={healthState}
          onRefresh={handleRefresh}
          refreshing={isRefreshing}
        />

        {activeView === 'overview' ? (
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
              onStatusObserved={handleStatusObserved}
              onHeartbeatSent={handleRefresh}
              onSelectService={setSelectedServiceId}
            />
          </div>
        ) : activeView === 'dependencies' ? (
          <DependencyGraphPanel
            client={client}
            refreshToken={refreshToken + liveIncidentsToken}
            onInspectService={handleInspectService}
          />
        ) : (
          <IncidentsPanel
            client={client}
            refreshToken={refreshToken + liveIncidentsToken}
            serviceNameById={serviceNameById}
            onInspectService={handleInspectService}
          />
        )}
      </main>
    </div>
  );
}
