import type {
  IncidentResponse,
  ServerRealtimeMessage,
  ServiceRegistrationResponse,
  ServiceStatus,
} from '@pulseboard/shared';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { flushSync } from 'react-dom';

import { describeApiError, type ApiClient } from './api/client.js';
import type {
  RealtimeClient,
  RealtimeConnectionStatus,
  RealtimeHandlers,
} from './api/realtime.js';
import { ActiveIssuesBanner } from './components/ActiveIssuesBanner.js';
import { DependencyGraphPanel } from './components/DependencyGraphPanel.js';
import { HealthBanner, type HealthState } from './components/HealthBanner.js';
import type { IncidentEvidenceRequest } from './components/IncidentDetailCard.js';
import { IncidentsPanel } from './components/IncidentsPanel.js';
import { NotificationsPanel } from './components/NotificationsPanel.js';
import { OverviewMetricsStrip } from './components/OverviewMetricsStrip.js';
import { OverviewSideRail, type LiveActivityEntry } from './components/OverviewSideRail.js';
import {
  ServiceDetailPanel,
  type ServiceEvidenceTarget,
} from './components/ServiceDetailPanel.js';
import { ServicesPanel, type ServicesLoadState } from './components/ServicesPanel.js';
import { TelemetryHero } from './components/TelemetryHero.js';
import {
  buildInvestigationUrl,
  DEFAULT_WINDOW_MS,
  parseInvestigationUrl,
  type ActiveView,
} from './url-state.js';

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

type ThemeMode = 'dark' | 'light';

function readInitialTheme(): ThemeMode {
  if (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: light)').matches
  ) {
    return 'light';
  }
  return 'light';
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
  const initialUrlState = useMemo(
    () =>
      parseInvestigationUrl(typeof window !== 'undefined' ? window.location.search : ''),
    [],
  );
  const [activeView, setActiveView] = useState<ActiveView>(initialUrlState.view);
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
  const [liveEvents, setLiveEvents] = useState<readonly LiveActivityEntry[]>([]);
  const liveEventSeqRef = useRef(0);
  const serviceNameByIdRef = useRef<Record<string, string>>({});
  const [streamStatus, setStreamStatus] = useState<RealtimeConnectionStatus | null>(
    connectRealtime !== undefined ? 'connecting' : null,
  );
  const prevStreamStatusRef = useRef<RealtimeConnectionStatus | null>(null);
  const [healthState, setHealthState] = useState<HealthState>({ kind: 'loading' });
  const [servicesState, setServicesState] = useState<ServicesLoadState>({ kind: 'loading' });
  const [selectedServiceId, setSelectedServiceId] = useState<string | null>(
    initialUrlState.serviceId,
  );
  const [selectedIncidentId, setSelectedIncidentId] = useState<string | null>(
    initialUrlState.incidentId,
  );
  const [selectedMetric, setSelectedMetric] = useState<string | null>(initialUrlState.metric);
  const [summaryWindowMs, setSummaryWindowMs] = useState<number>(initialUrlState.windowMs);
  const [invalidServiceLinkId, setInvalidServiceLinkId] = useState<string | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const [scrolled, setScrolled] = useState(false);

  // Sliding stretchy rubber pill gliders for horizontal top nav and vertical left rail
  const navRef = useRef<HTMLElement | null>(null);
  const navGliderElRef = useRef<HTMLSpanElement | null>(null);
  const navTabRefs = useRef<Partial<Record<ActiveView, HTMLButtonElement | null>>>({});
  const navRectRef = useRef<{ x: number; y: number; width: number; height: number } | null>(null);
  const [navGlider, setNavGlider] = useState<{
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly ready: boolean;
  }>({ x: 0, y: 0, width: 0, height: 0, ready: false });

  const railRef = useRef<HTMLElement | null>(null);
  const railGliderElRef = useRef<HTMLSpanElement | null>(null);
  const railBtnRefs = useRef<Partial<Record<ActiveView, HTMLButtonElement | null>>>({});
  const railRectRef = useRef<{ x: number; y: number; width: number; height: number } | null>(null);
  const [railGlider, setRailGlider] = useState<{
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly ready: boolean;
  }>({ x: 0, y: 0, width: 0, height: 0, ready: false });

  const animateStretchyGlide = useCallback(
    (
      el: HTMLSpanElement | null,
      from: { x: number; y: number; width: number; height: number },
      to: { x: number; y: number; width: number; height: number },
      axis: 'horizontal' | 'vertical',
    ) => {
      if (el === null || typeof el.animate !== 'function') return;
      const reducedMotion =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (reducedMotion) return;

      for (const anim of el.getAnimations?.() ?? []) {
        anim.cancel();
      }

      if (axis === 'horizontal') {
        // Stretch from source tab all the way to destination tab, pinching vertically, then shrink into destination
        const sameRow = Math.abs(from.y - to.y) < 4;
        const bridgeLeft = sameRow ? Math.min(from.x, to.x) : to.x;
        const bridgeRight = sameRow
          ? Math.max(from.x + from.width, to.x + to.width)
          : to.x + to.width;
        const stretchedW = sameRow ? bridgeRight - bridgeLeft : Math.max(from.width, to.width) * 1.2;

        el.animate(
          [
            {
              transform: `translate3d(${String(from.x)}px, ${String(from.y)}px, 0) scaleY(1)`,
              width: `${String(from.width)}px`,
              height: `${String(from.height)}px`,
              easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            },
            {
              offset: 0.44,
              transform: `translate3d(${String(bridgeLeft)}px, ${String(to.y)}px, 0) scaleY(0.82)`,
              width: `${String(stretchedW)}px`,
              height: `${String(to.height)}px`,
              easing: 'cubic-bezier(0.34, 1.48, 0.64, 1)',
            },
            {
              transform: `translate3d(${String(to.x)}px, ${String(to.y)}px, 0) scaleY(1)`,
              width: `${String(to.width)}px`,
              height: `${String(to.height)}px`,
            },
          ],
          { duration: 480, fill: 'none' },
        );
      } else {
        // Stretch vertically from source icon to destination icon, pinching horizontally, then shrink back to circle
        const bridgeTop = Math.min(from.y, to.y);
        const bridgeBottom = Math.max(from.y + from.height, to.y + to.height);
        const stretchedH = bridgeBottom - bridgeTop;

        el.animate(
          [
            {
              transform: `translate3d(${String(from.x)}px, ${String(from.y)}px, 0) scaleX(1)`,
              width: `${String(from.width)}px`,
              height: `${String(from.height)}px`,
              borderRadius: '999px',
              easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            },
            {
              offset: 0.44,
              transform: `translate3d(${String(to.x)}px, ${String(bridgeTop)}px, 0) scaleX(0.78)`,
              width: `${String(to.width)}px`,
              height: `${String(stretchedH)}px`,
              borderRadius: '999px',
              easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
            },
            {
              transform: `translate3d(${String(to.x)}px, ${String(to.y)}px, 0) scaleX(1)`,
              width: `${String(to.width)}px`,
              height: `${String(to.height)}px`,
              borderRadius: '999px',
            },
          ],
          { duration: 480, fill: 'none' },
        );
      }
    },
    [],
  );

  const measureGliders = useCallback(
    (animate: boolean) => {
      const activeNavBtn = navTabRefs.current[activeView];
      if (activeNavBtn !== null && activeNavBtn !== undefined) {
        const nextRect = {
          x: activeNavBtn.offsetLeft,
          y: activeNavBtn.offsetTop,
          width: activeNavBtn.offsetWidth,
          height: activeNavBtn.offsetHeight,
        };
        if (nextRect.width > 0 && nextRect.height > 0) {
          const prevRect = navRectRef.current;
          const moved =
            prevRect !== null && (prevRect.x !== nextRect.x || prevRect.y !== nextRect.y);
          navRectRef.current = nextRect;
          setNavGlider({ ...nextRect, ready: true });
          if (animate && moved && prevRect !== null) {
            animateStretchyGlide(navGliderElRef.current, prevRect, nextRect, 'horizontal');
          }
        }
      }

      const activeRailBtn = railBtnRefs.current[activeView];
      if (activeRailBtn !== null && activeRailBtn !== undefined) {
        const nextRect = {
          x: activeRailBtn.offsetLeft,
          y: activeRailBtn.offsetTop,
          width: activeRailBtn.offsetWidth,
          height: activeRailBtn.offsetHeight,
        };
        if (nextRect.width > 0 && nextRect.height > 0) {
          const prevRect = railRectRef.current;
          const moved =
            prevRect !== null && (prevRect.y !== nextRect.y || prevRect.x !== nextRect.x);
          railRectRef.current = nextRect;
          setRailGlider({ ...nextRect, ready: true });
          if (animate && moved && prevRect !== null) {
            animateStretchyGlide(railGliderElRef.current, prevRect, nextRect, 'vertical');
          }
        }
      }
    },
    [activeView, animateStretchyGlide],
  );

  useLayoutEffect(() => {
    measureGliders(true);
  }, [measureGliders]);

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      measureGliders(false);
    });
    if (navRef.current !== null) ro.observe(navRef.current);
    if (railRef.current !== null) ro.observe(railRef.current);
    return () => ro.disconnect();
  }, [measureGliders]);

  // Scroll-linked motion: rAF-throttled CSS variables for progress bar, header depth, and hero parallax.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let rafId = 0;

    const update = (): void => {
      rafId = 0;
      const y = window.scrollY || 0;
      const maxScroll = Math.max(
        1,
        document.documentElement.scrollHeight - window.innerHeight,
      );
      const progress = Math.min(1, Math.max(0, y / maxScroll));
      const heroShift = Math.min(24, y * 0.16);
      const el = shellRef.current;
      if (el !== null) {
        el.style.setProperty('--scroll-progress', progress.toFixed(4));
        el.style.setProperty('--scroll-hero-shift', `${heroShift.toFixed(1)}px`);
      }
      setScrolled(y > 6);
    };

    const onScroll = (): void => {
      if (rafId === 0) {
        rafId = window.requestAnimationFrame(update);
      }
    };

    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    return () => {
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, []);
  const applyingPopstateRef = useRef(false);
  const hasHydratedUrlRef = useRef(false);
  const [evidenceTarget, setEvidenceTarget] = useState<ServiceEvidenceTarget | null>(null);
  const evidenceNonceRef = useRef(0);
  const selectedServiceIdRef = useRef<string | null>(null);
  selectedServiceIdRef.current = selectedServiceId;
  const [statusByServiceId, setStatusByServiceId] = useState<Record<string, ServiceStatus>>({});
  const [lastHeartbeatAtByServiceId, setLastHeartbeatAtByServiceId] = useState<
    Record<string, number | null>
  >({});
  const [openIncidentCountByServiceId, setOpenIncidentCountByServiceId] = useState<
    Record<string, number>
  >({});
  const [openIncidentsList, setOpenIncidentsList] = useState<readonly IncidentResponse[]>([]);
  const [isNarrowViewport, setIsNarrowViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 960px)').matches
      : false,
  );
  const [mobileDetailOpen, setMobileDetailOpen] = useState<boolean>(
    initialUrlState.serviceId !== null,
  );
  const [returnFocusServiceId, setReturnFocusServiceId] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia('(max-width: 960px)');
    setIsNarrowViewport(mql.matches);
    const onChange = (event: MediaQueryListEvent): void => {
      setIsNarrowViewport(event.matches);
    };
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    }
    return undefined;
  }, []);

  useEffect(() => {
    document.documentElement.dataset['theme'] = theme;
  }, [theme]);

  // Keep browser URL in sync with investigation state (view, service, incident, metric, window)
  // so links can be copied/shared and Browser Back/Forward work reliably.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.history?.pushState !== 'function') {
      return;
    }
    if (applyingPopstateRef.current) {
      applyingPopstateRef.current = false;
      return;
    }
    const nextUrl = buildInvestigationUrl(
      {
        view: activeView,
        serviceId: selectedServiceId,
        incidentId: selectedIncidentId,
        metric: selectedMetric,
        windowMs: summaryWindowMs,
      },
      window.location.pathname || '/',
    );
    const currentUrl = `${window.location.pathname || '/'}${window.location.search}`;
    if (nextUrl !== currentUrl) {
      if (!hasHydratedUrlRef.current) {
        window.history.replaceState(null, '', nextUrl);
      } else {
        window.history.pushState(null, '', nextUrl);
      }
    }
    hasHydratedUrlRef.current = true;
    setLinkCopied(false);
  }, [activeView, selectedServiceId, selectedIncidentId, selectedMetric, summaryWindowMs]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handlePopState = (): void => {
      applyingPopstateRef.current = true;
      const parsed = parseInvestigationUrl(window.location.search);
      setActiveView(parsed.view);
      setSelectedServiceId(parsed.serviceId);
      setSelectedIncidentId(parsed.incidentId);
      setSelectedMetric(parsed.metric);
      setSummaryWindowMs(parsed.windowMs);
      setInvalidServiceLinkId(null);
    };
    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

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

        const [result, graphResult, openIncidentsResult] = await Promise.all([
          client.listServices(controller.signal),
          client.getDependencyGraph(controller.signal).catch(() => null),
          client.listIncidents({ status: 'open', limit: 25 }, controller.signal).catch(() => null),
        ]);
        if (!active) return;
        setServicesState({ kind: 'ready', services: result.services });
        if (openIncidentsResult !== null) {
          setOpenIncidentsList(openIncidentsResult.incidents);
        }
        setSelectedServiceId((current) => {
          if (current !== null && result.services.some((s) => s.id === current)) {
            setInvalidServiceLinkId(null);
            return current;
          }
          if (current !== null) {
            setInvalidServiceLinkId(current);
            return null;
          }
          setInvalidServiceLinkId(null);
          return result.services[0]?.id ?? null;
        });

        if (graphResult !== null && graphResult.nodes.length > 0) {
          const nextStatuses: Record<string, ServiceStatus> = {};
          const nextCounts: Record<string, number> = {};
          const nextHeartbeats: Record<string, number | null> = {};
          for (const node of graphResult.nodes) {
            nextStatuses[node.id] = node.status;
            if (node.openIncidentCount > 0) {
              nextCounts[node.id] = node.openIncidentCount;
            }
            if (node.lastHeartbeatAt !== undefined) {
              nextHeartbeats[node.id] = node.lastHeartbeatAt;
            }
          }
          setStatusByServiceId(nextStatuses);
          setOpenIncidentCountByServiceId(nextCounts);
          setLastHeartbeatAtByServiceId((prev) => ({ ...prev, ...nextHeartbeats }));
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

    const pushLiveEvent = (
      kind: LiveActivityEntry['kind'],
      serviceId: string,
      summary: string,
      timestamp: number,
      explicitName?: string,
    ): void => {
      liveEventSeqRef.current += 1;
      const serviceName = explicitName ?? serviceNameByIdRef.current[serviceId] ?? serviceId;
      const entry: LiveActivityEntry = {
        id: `evt_${String(liveEventSeqRef.current)}`,
        timestamp,
        kind,
        serviceName,
        summary,
      };
      setLiveEvents((prev) => [entry, ...prev].slice(0, 8));
    };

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
          pushLiveEvent('service', service.id, 'Service registered', service.createdAt, service.name);
          break;
        }
        case 'service.heartbeat': {
          const { heartbeat } = message;
          setStatusByServiceId((prev) => ({
            ...prev,
            [heartbeat.serviceId]: heartbeat.status,
          }));
          setLastHeartbeatAtByServiceId((prev) => ({
            ...prev,
            [heartbeat.serviceId]: heartbeat.receivedAt,
          }));
          if (selectedServiceIdRef.current === heartbeat.serviceId) {
            setLiveDetailToken((t) => t + 1);
          }
          pushLiveEvent('heartbeat', heartbeat.serviceId, 'Heartbeat received', heartbeat.receivedAt);
          break;
        }
        case 'measurement.created': {
          const { measurement } = message;
          if (selectedServiceIdRef.current === measurement.serviceId) {
            setLiveDetailToken((t) => t + 1);
          }
          pushLiveEvent(
            'measurement',
            measurement.serviceId,
            `${measurement.metric} = ${String(measurement.value)}`,
            measurement.receivedAt,
          );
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
          setOpenIncidentsList((prev) =>
            prev.some((i) => i.id === incident.id) ? prev : [incident, ...prev],
          );
          setLiveIncidentsToken((t) => t + 1);
          if (selectedServiceIdRef.current === incident.serviceId) {
            setLiveDetailToken((t) => t + 1);
          }
          pushLiveEvent(
            'incident_open',
            incident.serviceId,
            incident.incidentType === 'SERVICE_STALE'
              ? 'Stale heartbeat incident opened'
              : 'Metric threshold incident opened',
            incident.openedAt,
          );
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
          setOpenIncidentsList((prev) => prev.filter((i) => i.id !== incident.id));
          setLiveIncidentsToken((t) => t + 1);
          if (selectedServiceIdRef.current === incident.serviceId) {
            setLiveDetailToken((t) => t + 1);
          }
          pushLiveEvent(
            'incident_resolved',
            incident.serviceId,
            'Incident resolved',
            incident.resolvedAt ?? Date.now(),
          );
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
  serviceNameByIdRef.current = serviceNameById;

  const totalOpenIncidents = useMemo(
    () =>
      Object.values(openIncidentCountByServiceId).reduce((sum, count) => sum + count, 0),
    [openIncidentCountByServiceId],
  );

  const handleStatusObserved = useCallback(
    (serviceId: string, status: ServiceStatus, lastHeartbeatAt?: number | null) => {
      setStatusByServiceId((prev) => {
        if (prev[serviceId] === status) return prev;
        return { ...prev, [serviceId]: status };
      });
      if (lastHeartbeatAt !== undefined) {
        setLastHeartbeatAtByServiceId((prev) => {
          if (prev[serviceId] === lastHeartbeatAt) return prev;
          return { ...prev, [serviceId]: lastHeartbeatAt };
        });
      }
    },
    [],
  );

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
    setInvalidServiceLinkId(null);
    setSelectedServiceId(serviceId);
    setSelectedMetric(null);
    setEvidenceTarget(null);
    setMobileDetailOpen(true);
    setActiveView('overview');
  }, []);

  const handleOpenIncidentFromOverview = useCallback((incidentId: string, serviceId: string) => {
    setSelectedServiceId(serviceId);
    setSelectedIncidentId(incidentId);
    setActiveView('incidents');
  }, []);

  const handleSelectServiceFromList = useCallback((serviceId: string | null) => {
    setInvalidServiceLinkId(null);
    setSelectedServiceId(serviceId);
    setSelectedMetric(null);
    if (serviceId !== null) {
      setMobileDetailOpen(true);
    }
  }, []);

  const handleBackToServiceList = useCallback(() => {
    setReturnFocusServiceId(selectedServiceIdRef.current);
    setMobileDetailOpen(false);
  }, []);

  const handleFocusServiceHandled = useCallback(() => {
    setReturnFocusServiceId(null);
  }, []);

  const handleRecoverInvalidService = useCallback(() => {
    setInvalidServiceLinkId(null);
    setSelectedMetric(null);
    setSummaryWindowMs(DEFAULT_WINDOW_MS);
    setActiveView('overview');
    if (servicesState.kind === 'ready') {
      setSelectedServiceId(servicesState.services[0]?.id ?? null);
    } else {
      setSelectedServiceId(null);
    }
  }, [servicesState]);

  const handleCopyInvestigationLink = useCallback(async () => {
    if (
      typeof window === 'undefined' ||
      typeof navigator === 'undefined' ||
      navigator.clipboard === undefined
    ) {
      return;
    }
    try {
      await navigator.clipboard.writeText(window.location.href);
      setLinkCopied(true);
    } catch {
      setLinkCopied(false);
    }
  }, []);

  const handleInspectEvidence = useCallback((request: IncidentEvidenceRequest) => {
    evidenceNonceRef.current += 1;
    setInvalidServiceLinkId(null);
    setSelectedServiceId(request.serviceId);
    if (request.metric !== undefined) {
      setSelectedMetric(request.metric);
    }
    setMobileDetailOpen(true);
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

  const handleToggleTheme = useCallback(
    (triggerEl: HTMLElement | null) => {
      const nextTheme: ThemeMode = theme === 'dark' ? 'light' : 'dark';
      const applyTheme = (): void => {
        document.documentElement.dataset['theme'] = nextTheme;
        flushSync(() => {
          setTheme(nextTheme);
        });
      };

      const reducedMotion =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      const docWithTransition = document as Document & {
        startViewTransition?: (callback: () => void) => { readonly ready: Promise<void> };
      };

      if (
        typeof docWithTransition.startViewTransition !== 'function' ||
        reducedMotion ||
        triggerEl === null
      ) {
        applyTheme();
        return;
      }

      const rect = triggerEl.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const maxRadius = Math.hypot(
        Math.max(x, window.innerWidth - x),
        Math.max(y, window.innerHeight - y),
      );

      docWithTransition
        .startViewTransition(applyTheme)
        .ready.then(() => {
          document.documentElement.animate(
            {
              clipPath: [
                `circle(0px at ${String(x)}px ${String(y)}px)`,
                `circle(${String(maxRadius)}px at ${String(x)}px ${String(y)}px)`,
              ],
            },
            {
              duration: 620,
              easing: 'cubic-bezier(0.65, 0, 0.35, 1)',
              pseudoElement: '::view-transition-new(root)',
            },
          );
        })
        .catch(() => {
          // Graceful fallback if the view transition is interrupted.
        });
    },
    [theme],
  );

  const isRefreshing = healthState.kind === 'loading' || servicesState.kind === 'loading';

  return (
    <div ref={shellRef} className="app-shell" data-scrolled={scrolled ? 'true' : 'false'}>
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>

      <header className="top-bar">
        <div className="scroll-progress-bar" aria-hidden="true" />
        <div className="top-bar-brand">
          <div className="brand-title-row">
            <span className="brand-mark" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                <path
                  d="M3 12.5H7.5L10 6.5L14 17.5L16.5 12.5H21"
                  stroke="currentColor"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
            <div>
              <h1>PulseBoard</h1>
            </div>
          </div>
        </div>

        <nav
          ref={navRef}
          className="primary-nav"
          data-glider-ready={navGlider.ready ? 'true' : undefined}
          aria-label="Primary"
        >
          {navGlider.ready && (
            <span
              ref={navGliderElRef}
              className="nav-pill-glider"
              aria-hidden="true"
              style={{
                width: `${String(navGlider.width)}px`,
                height: `${String(navGlider.height)}px`,
                transform: `translate3d(${String(navGlider.x)}px, ${String(navGlider.y)}px, 0)`,
              }}
            />
          )}
          <button
            ref={(el) => {
              navTabRefs.current.overview = el;
            }}
            type="button"
            className="nav-tab"
            aria-pressed={activeView === 'overview'}
            onClick={() => setActiveView('overview')}
          >
            Overview
          </button>
          <button
            ref={(el) => {
              navTabRefs.current.incidents = el;
            }}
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
            ref={(el) => {
              navTabRefs.current.dependencies = el;
            }}
            type="button"
            className="nav-tab"
            aria-pressed={activeView === 'dependencies'}
            onClick={() => setActiveView('dependencies')}
          >
            Dependencies
          </button>
          <button
            ref={(el) => {
              navTabRefs.current.notifications = el;
            }}
            type="button"
            className="nav-tab"
            aria-pressed={activeView === 'notifications'}
            onClick={() => setActiveView('notifications')}
          >
            Notifications
          </button>
        </nav>

        <div className="top-bar-right">
          <HealthBanner
            state={healthState}
            streamStatus={streamStatus}
            onRefresh={handleRefresh}
            refreshing={isRefreshing}
          />
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            onClick={() => void handleCopyInvestigationLink()}
          >
            {linkCopied ? 'Link copied' : 'Copy link'}
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-compact theme-toggle-btn"
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            onClick={(e) => handleToggleTheme(e.currentTarget)}
          >
            {theme === 'dark' ? 'Light theme' : 'Dark theme'}
          </button>
          {authEnabled && !authRequired && (
            <button type="button" className="btn btn-ghost btn-compact" onClick={handleSignOut}>
              Sign out
            </button>
          )}
        </div>
      </header>

      <aside
        ref={railRef}
        className="corbel-rail"
        data-glider-ready={railGlider.ready ? 'true' : undefined}
        aria-label="Quick navigation"
      >
        {railGlider.ready && (
          <span
            ref={railGliderElRef}
            className="rail-pill-glider"
            aria-hidden="true"
            style={{
              width: `${String(railGlider.width)}px`,
              height: `${String(railGlider.height)}px`,
              transform: `translate3d(${String(railGlider.x)}px, ${String(railGlider.y)}px, 0)`,
            }}
          />
        )}
        <button
          ref={(el) => {
            railBtnRefs.current.overview = el;
          }}
          type="button"
          className="corbel-rail-btn"
          data-active={activeView === 'overview' ? 'true' : undefined}
          title="Overview"
          aria-label="Quick: fleet"
          onClick={() => setActiveView('overview')}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="3" width="7" height="7" rx="1.5" />
            <rect x="14" y="3" width="7" height="7" rx="1.5" />
            <rect x="3" y="14" width="7" height="7" rx="1.5" />
            <rect x="14" y="14" width="7" height="7" rx="1.5" />
          </svg>
        </button>
        <button
          ref={(el) => {
            railBtnRefs.current.incidents = el;
          }}
          type="button"
          className="corbel-rail-btn"
          data-active={activeView === 'incidents' ? 'true' : undefined}
          title="Incidents"
          aria-label="Quick: alerts"
          onClick={() => setActiveView('incidents')}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
            <line x1="12" y1="9" x2="12" y2="13" />
            <line x1="12" y1="17" x2="12.01" y2="17" />
          </svg>
          {totalOpenIncidents > 0 && <span className="corbel-rail-dot" aria-hidden="true" />}
        </button>
        <button
          ref={(el) => {
            railBtnRefs.current.dependencies = el;
          }}
          type="button"
          className="corbel-rail-btn"
          data-active={activeView === 'dependencies' ? 'true' : undefined}
          title="Dependencies"
          aria-label="Quick: topology"
          onClick={() => setActiveView('dependencies')}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="6" cy="12" r="3" />
            <circle cx="18" cy="6" r="3" />
            <circle cx="18" cy="18" r="3" />
            <line x1="8.7" y1="10.7" x2="15.3" y2="7.3" />
            <line x1="8.7" y1="13.3" x2="15.3" y2="16.7" />
          </svg>
        </button>
        <button
          ref={(el) => {
            railBtnRefs.current.notifications = el;
          }}
          type="button"
          className="corbel-rail-btn"
          data-active={activeView === 'notifications' ? 'true' : undefined}
          title="Notifications"
          aria-label="Quick: webhooks"
          onClick={() => setActiveView('notifications')}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
            <path d="M13.73 21a2 2 0 0 1-3.46 0" />
          </svg>
        </button>
        <span className="corbel-rail-divider" aria-hidden="true" />
        <button
          type="button"
          className="corbel-rail-btn"
          title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          aria-label="Toggle appearance"
          onClick={(e) => handleToggleTheme(e.currentTarget)}
        >
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
          </svg>
        </button>
      </aside>

      <main id="main-content" className="workspace">
        {healthState.kind === 'error' && (
          <div className="api-error-banner" data-testid="api-error-banner">
            <span role="alert">{healthState.message}</span>
            <button
              type="button"
              className="btn btn-secondary btn-compact"
              onClick={handleRefresh}
              disabled={isRefreshing}
            >
              Retry
            </button>
          </div>
        )}

        {(streamStatus === 'reconnecting' || streamStatus === 'disconnected') && (
          <div
            className="stream-recovery-banner"
            role="status"
            aria-live="polite"
            data-testid="stream-reconnecting-banner"
          >
            <span>
              {streamStatus === 'reconnecting'
                ? 'Live stream reconnecting — data may be slightly behind until the connection recovers.'
                : 'Live stream offline — automatic updates are paused.'}
            </span>
            <button
              type="button"
              className="btn btn-secondary btn-compact"
              onClick={handleRefresh}
              disabled={isRefreshing}
            >
              Refresh now
            </button>
          </div>
        )}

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
            <TelemetryHero
              serviceCount={servicesState.kind === 'ready' ? servicesState.services.length : 0}
              healthyCount={
                servicesState.kind === 'ready'
                  ? servicesState.services.filter((s) => statusByServiceId[s.id] === 'healthy')
                      .length
                  : 0
              }
              staleCount={
                servicesState.kind === 'ready'
                  ? servicesState.services.filter((s) => statusByServiceId[s.id] === 'stale').length
                  : 0
              }
              openIncidentCount={totalOpenIncidents}
              theme={theme}
            />
            <ActiveIssuesBanner
              openIncidents={openIncidentsList}
              services={servicesState.kind === 'ready' ? servicesState.services : []}
              statusByServiceId={statusByServiceId}
              serviceNameById={serviceNameById}
              onOpenIncident={handleOpenIncidentFromOverview}
              onInspectService={handleInspectService}
            />
            <OverviewMetricsStrip
              services={servicesState.kind === 'ready' ? servicesState.services : []}
              statusByServiceId={statusByServiceId}
              totalOpenIncidents={totalOpenIncidents}
              onOpenIncidentsClick={() => setActiveView('incidents')}
            />
            {invalidServiceLinkId !== null && (
              <div className="invalid-link-banner" role="alert" data-testid="invalid-link-banner">
                <p className="invalid-link-message">
                  <strong className="invalid-link-label">Service not found:</strong>{' '}
                  <code className="mono-id">{invalidServiceLinkId}</code> does not match an active
                  service. The link may be outdated or invalid.
                </p>
                <button
                  type="button"
                  className="btn btn-secondary btn-compact"
                  onClick={handleRecoverInvalidService}
                >
                  Return to overview
                </button>
              </div>
            )}
            <div
              className={`overview-grid${isNarrowViewport ? ' overview-grid-narrow' : ''}${servicesState.kind === 'ready' && servicesState.services.length === 0 ? ' overview-grid-empty' : ''}`}
              data-narrow-mode={isNarrowViewport ? (mobileDetailOpen ? 'detail' : 'list') : 'split'}
            >
              {(!isNarrowViewport || !mobileDetailOpen || selectedServiceId === null) && (
                <div className="overview-left-rail">
                  <ServicesPanel
                    client={client}
                    state={servicesState}
                    selectedServiceId={selectedServiceId}
                    statusByServiceId={statusByServiceId}
                    lastHeartbeatAtByServiceId={lastHeartbeatAtByServiceId}
                    openIncidentCountByServiceId={openIncidentCountByServiceId}
                    focusServiceId={returnFocusServiceId}
                    onFocusServiceHandled={handleFocusServiceHandled}
                    onSelectService={handleSelectServiceFromList}
                    onServiceCreated={handleServiceCreated}
                    onRetry={handleRefresh}
                  />
                  {servicesState.kind === 'ready' && servicesState.services.length > 0 && (
                    <OverviewSideRail
                      client={client}
                      refreshToken={refreshToken + liveIncidentsToken}
                      selectedServiceId={selectedServiceId}
                      serviceNameById={serviceNameById}
                      liveEvents={liveEvents}
                      streamStatus={streamStatus}
                      onOpenIncident={handleOpenIncidentFromOverview}
                      onSelectService={handleInspectService}
                      onOpenIncidentsView={() => setActiveView('incidents')}
                      onOpenDependenciesView={() => setActiveView('dependencies')}
                    />
                  )}
                </div>
              )}
              {!(servicesState.kind === 'ready' && servicesState.services.length === 0) &&
                (!isNarrowViewport || (mobileDetailOpen && selectedServiceId !== null)) && (
                  <ServiceDetailPanel
                  client={client}
                  serviceId={selectedServiceId}
                  refreshToken={refreshToken + liveDetailToken}
                  authEnabled={authEnabled}
                  selectedMetric={selectedMetric}
                  onSelectMetric={setSelectedMetric}
                  summaryWindowMs={summaryWindowMs}
                  onSummaryWindowChange={setSummaryWindowMs}
                  evidenceTarget={evidenceTarget}
                  onEvidenceTargetHandled={handleEvidenceTargetHandled}
                  onStatusObserved={handleStatusObserved}
                  onHeartbeatSent={handleRefresh}
                  onSelectService={handleInspectService}
                  {...(isNarrowViewport ? { onBackToList: handleBackToServiceList } : {})}
                />
              )}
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
            selectedIncidentId={selectedIncidentId}
            onSelectIncident={setSelectedIncidentId}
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
