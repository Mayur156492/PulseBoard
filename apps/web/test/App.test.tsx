import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  toServerTimestamp,
  type AuthStatusResponse,
  type DependencyGraphResponse,
  type HealthReport,
  type IncidentListResponse,
  type IncidentResponse,
  type MeasurementListResponse,
  type MetricRuleListResponse,
  type MetricRuleResponse,
  type MetricSummaryResponse,
  type ServerRealtimeMessage,
  type ServiceDependencyEdge,
  type ServiceDetailResponse,
  type ServiceHeartbeatResponse,
  type ServiceImpactResponse,
  type ServiceListResponse,
  type ServiceRegistrationResponse,
  type ServiceTokenCreatedResponse,
  type ServiceTokenListResponse,
} from '@pulseboard/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '../src/App.js';
import { ApiRequestError, type ApiClient } from '../src/api/client.js';
import type { RealtimeHandlers } from '../src/api/realtime.js';

const REPORT: HealthReport = {
  status: 'ok',
  version: '0.1.0',
  startedAt: toServerTimestamp(new Date('2026-10-04T11:00:00.000Z')),
  checkedAt: toServerTimestamp(new Date('2026-10-04T12:00:00.000Z')),
  checks: [{ name: 'process', status: 'ok' }],
};

const SERVICE_A: ServiceRegistrationResponse = {
  id: 'svc_aaaaaaaaaaaaaaaaa',
  name: 'payment-api',
  description: 'Handles checkout and authorization',
  createdAt: toServerTimestamp(new Date('2026-10-04T10:00:00.000Z')),
};

const SERVICE_B: ServiceRegistrationResponse = {
  id: 'svc_bbbbbbbbbbbbbbbbb',
  name: 'auth-service',
  createdAt: toServerTimestamp(new Date('2026-10-04T10:05:00.000Z')),
};

const DETAIL_A: ServiceDetailResponse = {
  service: SERVICE_A,
  latestHeartbeat: {
    receivedAt: toServerTimestamp(new Date('2026-10-04T11:59:30.000Z')),
  },
  status: 'stale',
};

const INCIDENT_OPEN: IncidentResponse = {
  id: 'inc_11111111111111111',
  serviceId: SERVICE_A.id,
  incidentType: 'SERVICE_STALE',
  status: 'open',
  openedAt: Date.parse('2026-10-04T11:55:00.000Z'),
  resolvedAt: null,
};

const INCIDENT_RESOLVED: IncidentResponse = {
  id: 'inc_22222222222222222',
  serviceId: SERVICE_B.id,
  incidentType: 'SERVICE_STALE',
  status: 'resolved',
  openedAt: Date.parse('2026-10-04T11:00:00.000Z'),
  resolvedAt: Date.parse('2026-10-04T11:10:00.000Z'),
};

function fakeClient(overrides: Partial<ApiClient> = {}): ApiClient {
  return {
    getHealth: vi.fn(async () => REPORT),
    getReadiness: vi.fn(async () => REPORT),
    getAuthStatus: vi.fn(
      async (): Promise<AuthStatusResponse> => ({
        authEnabled: false,
        authenticated: true,
        role: 'operator',
      }),
    ),
    listServiceTokens: vi.fn(async (): Promise<ServiceTokenListResponse> => ({ tokens: [] })),
    createServiceToken: vi.fn(
      async (serviceId, payload): Promise<ServiceTokenCreatedResponse> => ({
        token: 'pb_svc_test_token',
        metadata: {
          id: 'tok_11111111111111111',
          serviceId,
          label: payload.label,
          createdAt: toServerTimestamp(new Date('2026-10-04T12:00:00.000Z')),
          revokedAt: null,
        },
      }),
    ),
    revokeServiceToken: vi.fn(async () => undefined),
    listServices: vi.fn(async (): Promise<ServiceListResponse> => ({ services: [] })),
    createService: vi.fn(async (payload): Promise<ServiceRegistrationResponse> => ({
      id: 'svc_ccccccccccccccccc',
      name: payload.name,
      ...(payload.description !== undefined ? { description: payload.description } : {}),
      createdAt: toServerTimestamp(new Date('2026-10-04T12:01:00.000Z')),
    })),
    getServiceDetail: vi.fn(async (): Promise<ServiceDetailResponse> => DETAIL_A),
    sendHeartbeat: vi.fn(
      async (serviceId): Promise<ServiceHeartbeatResponse> => ({
        serviceId,
        receivedAt: toServerTimestamp(new Date('2026-10-04T12:02:00.000Z')),
        status: 'healthy',
      }),
    ),
    listMeasurements: vi.fn(async (): Promise<MeasurementListResponse> => ({ measurements: [] })),
    listIncidents: vi.fn(async (): Promise<IncidentListResponse> => ({ incidents: [] })),
    getIncident: vi.fn(async (): Promise<IncidentResponse> => INCIDENT_OPEN),
    getMetricSummary: vi.fn(
      async (serviceId): Promise<MetricSummaryResponse> => ({
        serviceId,
        windowMs: 300_000,
        from: toServerTimestamp(new Date('2026-10-04T11:55:00.000Z')),
        to: toServerTimestamp(new Date('2026-10-04T12:00:00.000Z')),
        metrics: [],
      }),
    ),
    listMetricRules: vi.fn(async (): Promise<MetricRuleListResponse> => ({ rules: [] })),
    createMetricRule: vi.fn(
      async (serviceId, payload): Promise<MetricRuleResponse> => ({
        id: 'rul_11111111111111111',
        serviceId,
        metric: payload.metric,
        operator: payload.operator,
        threshold: payload.threshold,
        windowMs: payload.windowMs,
        minSamples: payload.minSamples ?? 1,
        createdAt: toServerTimestamp(new Date('2026-10-04T12:00:00.000Z')),
      }),
    ),
    deleteMetricRule: vi.fn(async () => undefined),
    getDependencyGraph: vi.fn(
      async (): Promise<DependencyGraphResponse> => ({ nodes: [], edges: [] }),
    ),
    getServiceImpact: vi.fn(
      async (serviceId): Promise<ServiceImpactResponse> => ({
        serviceId,
        upstream: [],
        downstream: [],
        affectedUpstream: [],
      }),
    ),
    addServiceDependency: vi.fn(
      async (serviceId, dependsOnServiceId): Promise<ServiceDependencyEdge> => ({
        serviceId,
        dependsOnServiceId,
        createdAt: toServerTimestamp(new Date('2026-10-04T12:00:00.000Z')),
      }),
    ),
    removeServiceDependency: vi.fn(async () => undefined),
    getNotificationConfig: vi.fn(async () => ({
      webhookUrl: '',
      enabled: false,
      updatedAt: null,
    })),
    updateNotificationConfig: vi.fn(async (payload) => ({
      webhookUrl: payload.webhookUrl,
      enabled: payload.enabled,
      updatedAt: toServerTimestamp(new Date('2026-10-04T12:00:00.000Z')),
    })),
    sendTestNotification: vi.fn(async () => ({
      delivery: {
        id: 'dlv_test_1',
        eventType: 'test' as const,
        incidentId: null,
        serviceId: null,
        targetUrl: 'https://hooks.example.com/pulseboard',
        status: 'delivered' as const,
        httpStatus: 200,
        errorMessage: null,
        attemptedAt: toServerTimestamp(new Date('2026-10-04T12:00:00.000Z')),
      },
    })),
    listNotificationDeliveries: vi.fn(async () => ({ deliveries: [] })),
    getServiceMute: vi.fn(async () => ({ mute: null })),
    createServiceMute: vi.fn(async (serviceId, payload) => ({
      mute: {
        id: 'mut_test_1',
        serviceId,
        mutedUntil: toServerTimestamp(payload.mutedUntil),
        ...(payload.reason !== undefined ? { reason: payload.reason } : {}),
        createdAt: toServerTimestamp(new Date('2026-10-04T12:00:00.000Z')),
        endedAt: null,
      },
    })),
    endServiceMute: vi.fn(async () => ({ mute: null })),
    listChangeMarkers: vi.fn(async () => ({ markers: [] })),
    createChangeMarker: vi.fn(async (serviceId, payload) => ({
      id: 'mrk_test_1',
      serviceId,
      kind: payload.kind ?? 'deployment',
      title: payload.title,
      ...(payload.version !== undefined ? { version: payload.version } : {}),
      timestamp: toServerTimestamp(payload.timestamp ?? Date.parse('2026-10-04T12:00:00.000Z')),
      createdAt: toServerTimestamp(Date.parse('2026-10-04T12:00:00.000Z')),
    })),
    ...overrides,
  };
}

describe('App', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('shows a loading state before the response arrives', () => {
    render(<App client={fakeClient()} />);

    expect(screen.getByTestId('health-state').textContent).toContain('Checking API status');
  });

  it('renders the health report once it arrives', async () => {
    render(<App client={fakeClient()} />);

    // Wait on the panel, not a text match: the loading text also contains
    // "API status", so a regex would match the wrong element.
    await waitFor(() => {
      expect(screen.getByTestId('health-state').textContent).toContain('API status:');
    });

    const panel = screen.getByTestId('health-state');
    expect(panel.textContent).toContain('ok');
    expect(screen.getByText(/v0\.1\.0/)).toBeDefined();
    expect(screen.getByText('process: ok')).toBeDefined();
  });

  it('renders each check message when the API supplies one', async () => {
    const client = fakeClient({
      getHealth: vi.fn(async (): Promise<HealthReport> => ({
        ...REPORT,
        status: 'degraded',
        checks: [
          { name: 'database', status: 'ok' },
          { name: 'migrations', status: 'degraded', message: '2 pending migration(s)' },
        ],
      })),
    });

    render(<App client={client} />);

    await waitFor(() => {
      expect(screen.getByTestId('health-state').textContent).toContain('API status:');
    });

    expect(screen.getByText('migrations: degraded — 2 pending migration(s)')).toBeDefined();
  });

  it('shows an error state with the request id when the API fails', async () => {
    const client = fakeClient({
      getHealth: vi.fn(async () => {
        throw new ApiRequestError('Service not found', {
          code: 'NOT_FOUND',
          status: 404,
          requestId: 'req-7',
        });
      }),
    });

    render(<App client={client} />);

    const alert = await screen.findByRole('alert');

    expect(alert.textContent).toBe('Service not found (request req-7)');
  });

  it('shows an error state when the API is unreachable', async () => {
    const client = fakeClient({
      getHealth: vi.fn(async () => {
        throw new ApiRequestError('Could not reach the PulseBoard API', {
          code: 'NETWORK_ERROR',
        });
      }),
    });

    render(<App client={client} />);

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Could not reach the PulseBoard API',
    );
  });

  it('never renders an unexpected thrown value to the user', async () => {
    const client = fakeClient({
      getHealth: vi.fn(async () => {
        throw new Error('postgres://pulse:hunter2@db.internal');
      }),
    });

    render(<App client={client} />);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('An unexpected error occurred');
    expect(document.body.textContent).not.toContain('hunter2');
  });

  it('aborts the in-flight request when unmounted', () => {
    let receivedSignal: AbortSignal | undefined;

    const client = fakeClient({
      getHealth: vi.fn((signal?: AbortSignal) => {
        receivedSignal = signal;

        return new Promise<HealthReport>((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          });
        });
      }),
    });

    const { unmount } = render(<App client={client} />);

    expect(receivedSignal?.aborted).toBe(false);

    unmount();

    // Unmounting must abort, otherwise the request outlives the component that
    // asked for it.
    expect(receivedSignal?.aborted).toBe(true);
  });

  it('does not update state after unmount when the request resolves late', async () => {
    let resolveHealth: ((value: HealthReport) => void) | undefined;
    const client = fakeClient({
      getHealth: vi.fn(
        () =>
          new Promise<HealthReport>((resolve) => {
            resolveHealth = resolve;
          }),
      ),
    });
    const { unmount } = render(<App client={client} />);
    unmount();

    resolveHealth?.(REPORT);

    // React logs a warning if state is set after unmount; reaching the next tick
    // without an error or a thrown render is the observable guarantee.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByTestId('health-state')).toBeNull();
  });

  it('loads services, auto-selects the first service, and renders its telemetry and incidents', async () => {
    const client = fakeClient({
      listServices: vi.fn(async () => ({ services: [SERVICE_A, SERVICE_B] })),
      getServiceDetail: vi.fn(async () => DETAIL_A),
      listMeasurements: vi.fn(async () => ({
        measurements: [
          {
            id: 'msr_11111111111111111',
            serviceId: SERVICE_A.id,
            metric: 'latency_ms',
            value: 142.5,
            eventTimestamp: toServerTimestamp(new Date('2026-10-04T11:59:00.000Z')),
            receivedAt: toServerTimestamp(new Date('2026-10-04T11:59:01.000Z')),
          },
        ],
        nextCursor: 'cursor-page-2',
      })),
      listIncidents: vi.fn(async () => ({ incidents: [INCIDENT_OPEN] })),
    });

    render(<App client={client} />);

    expect(await screen.findByRole('heading', { name: 'payment-api' })).toBeDefined();
    expect(await screen.findByRole('img', { name: /Time-series chart for latency_ms/ })).toBeDefined();
    expect(screen.getAllByText('latency_ms').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/142\.5/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByTestId('recent-incidents-card').textContent).toContain(
      'payment-api — Stale heartbeat',
    );
    expect(screen.getByRole('button', { name: 'Load more measurements' })).toBeDefined();
  });

  it('registers a new service and validates empty names', async () => {
    const createService = vi.fn(async (payload: { name: string; description?: string }) => ({
      id: 'svc_ccccccccccccccccc',
      name: payload.name,
      ...(payload.description !== undefined ? { description: payload.description } : {}),
      createdAt: toServerTimestamp(new Date('2026-10-04T12:01:00.000Z')),
    }));

    const client = fakeClient({
      createService,
      getServiceDetail: vi.fn(
        async (serviceId: string): Promise<ServiceDetailResponse> => ({
          service: {
            id: serviceId,
            name: 'billing-worker',
            description: 'Invoice processor',
            createdAt: toServerTimestamp(new Date('2026-10-04T12:01:00.000Z')),
          },
          status: 'unknown',
        }),
      ),
    });

    render(<App client={client} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Register service' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create service' }));

    expect(await screen.findByRole('alert')).toBeDefined();
    expect(createService).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Service name'), {
      target: { value: 'billing-worker' },
    });
    fireEvent.change(screen.getByLabelText('Description (optional)'), {
      target: { value: 'Invoice processor' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create service' }));

    await waitFor(() => {
      expect(createService).toHaveBeenCalledWith({
        name: 'billing-worker',
        description: 'Invoice processor',
      });
    });

    expect(await screen.findByRole('heading', { name: 'billing-worker' })).toBeDefined();
  });

  it('sends a heartbeat and loads paginated measurements', async () => {
    const sendHeartbeat = vi.fn(async (serviceId: string): Promise<ServiceHeartbeatResponse> => ({
      serviceId,
      receivedAt: toServerTimestamp(new Date('2026-10-04T12:05:00.000Z')),
      status: 'healthy',
    }));

    const listMeasurements = vi
      .fn()
      .mockResolvedValueOnce({
        measurements: [
          {
            id: 'msr_1',
            serviceId: SERVICE_A.id,
            metric: 'latency_ms',
            value: 50,
            eventTimestamp: toServerTimestamp(new Date('2026-10-04T11:59:00.000Z')),
            receivedAt: toServerTimestamp(new Date('2026-10-04T11:59:01.000Z')),
          },
        ],
        nextCursor: 'cursor-2',
      })
      .mockResolvedValueOnce({
        measurements: [
          {
            id: 'msr_2',
            serviceId: SERVICE_A.id,
            metric: 'error_rate',
            value: 0.02,
            eventTimestamp: toServerTimestamp(new Date('2026-10-04T11:58:00.000Z')),
            receivedAt: toServerTimestamp(new Date('2026-10-04T11:58:01.000Z')),
          },
        ],
      });

    const client = fakeClient({
      listServices: vi.fn(async () => ({ services: [SERVICE_A] })),
      getServiceDetail: vi.fn(async () => DETAIL_A),
      listMeasurements,
      sendHeartbeat,
    });

    render(<App client={client} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Load more measurements' }));
    expect((await screen.findAllByText('error_rate')).length).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getByRole('button', { name: 'Send heartbeat' }));
    await waitFor(() => {
      expect(sendHeartbeat).toHaveBeenCalledWith(SERVICE_A.id, {});
    });
    expect(await screen.findByRole('status')).toBeDefined();
  });

  it('switches to the Incidents view, filters by status, and jumps back to a service', async () => {
    const listIncidents = vi.fn(async (query?: { status?: 'open' | 'resolved' }) => {
      if (query?.status === 'open') {
        return { incidents: [INCIDENT_OPEN] };
      }
      if (query?.status === 'resolved') {
        return { incidents: [INCIDENT_RESOLVED] };
      }
      return { incidents: [INCIDENT_OPEN, INCIDENT_RESOLVED] };
    });

    const client = fakeClient({
      listServices: vi.fn(async () => ({ services: [SERVICE_A, SERVICE_B] })),
      getServiceDetail: vi.fn(
        async (serviceId: string): Promise<ServiceDetailResponse> => ({
          service: serviceId === SERVICE_B.id ? SERVICE_B : SERVICE_A,
          status: serviceId === SERVICE_B.id ? 'healthy' : 'stale',
        }),
      ),
      listIncidents,
    });

    render(<App client={client} />);

    await screen.findByRole('heading', { name: 'payment-api' });

    fireEvent.click(screen.getByRole('button', { name: /Incidents/ }));
    expect(await screen.findByRole('heading', { name: 'Incident history' })).toBeDefined();
    expect(await screen.findByText(INCIDENT_OPEN.id)).toBeDefined();
    expect(screen.getByText(INCIDENT_RESOLVED.id)).toBeDefined();

    // Opening an open incident via its readable title and then switching to Resolved closes the detail card
    fireEvent.click(screen.getByRole('button', { name: 'payment-api — Stale heartbeat' }));
    expect(await screen.findByRole('heading', { name: 'Incident detail' })).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Resolved' }));
    await waitFor(() => {
      expect(screen.queryByText(INCIDENT_OPEN.id)).toBeNull();
      expect(screen.queryByRole('heading', { name: 'Incident detail' })).toBeNull();
    });
    expect(screen.getByText(INCIDENT_RESOLVED.id)).toBeDefined();

    // Open incident detail view & recovery timeline
    fireEvent.click(screen.getByRole('button', { name: INCIDENT_RESOLVED.id }));
    expect(await screen.findByRole('heading', { name: 'Incident detail' })).toBeDefined();
    expect(await screen.findByLabelText('Incident recovery timeline')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Close incident detail' }));

    fireEvent.click(screen.getByRole('button', { name: 'auth-service' }));
    expect(await screen.findByRole('heading', { name: 'auth-service' })).toBeDefined();
  });

  it('applies live WebSocket events to the dashboard and closes the stream on unmount', async () => {
    let handlers: RealtimeHandlers | undefined;
    const closeSpy = vi.fn();

    const client = fakeClient({
      listServices: vi.fn(async () => ({ services: [] })),
      getServiceDetail: vi.fn(
        async (): Promise<ServiceDetailResponse> => ({
          service: SERVICE_A,
          status: 'unknown',
        }),
      ),
    });

    const { unmount } = render(
      <App
        client={client}
        connectRealtime={(h) => {
          handlers = h;
          return { send: vi.fn(), close: closeSpy };
        }}
      />,
    );

    expect(screen.getByTestId('stream-status').textContent).toBe('Connecting');
    await screen.findByText('No services registered yet.');

    act(() => {
      handlers?.onStatusChange('connected');
      handlers?.onMessage({
        type: 'service.registered',
        serverTime: toServerTimestamp(1_700_000_000_000),
        service: SERVICE_A,
      });
    });

    expect(screen.getByTestId('stream-status').textContent).toBe('Live');
    expect(await screen.findByRole('heading', { name: 'payment-api' })).toBeDefined();

    const openedEvent: ServerRealtimeMessage = {
      type: 'incident.opened',
      serverTime: toServerTimestamp(1_700_000_050_000),
      incident: INCIDENT_OPEN,
    };
    act(() => {
      handlers?.onMessage(openedEvent);
    });

    expect(screen.getByText('1 open')).toBeDefined();

    unmount();
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('renders metric rollups and allows creating and deleting a threshold rule', async () => {
    const createMetricRule = vi.fn(
      async (
        serviceId: string,
        payload: {
          metric: string;
          operator: 'gt' | 'gte' | 'lt' | 'lte';
          threshold: number;
          windowMs: number;
          minSamples?: number;
        },
      ): Promise<MetricRuleResponse> => ({
        id: 'rul_aaaaaaaaaaaaaaaaa',
        serviceId,
        metric: payload.metric,
        operator: payload.operator,
        threshold: payload.threshold,
        windowMs: payload.windowMs,
        minSamples: payload.minSamples ?? 1,
        createdAt: toServerTimestamp(new Date('2026-10-04T12:00:00.000Z')),
      }),
    );
    const deleteMetricRule = vi.fn(async () => undefined);

    const client = fakeClient({
      listServices: vi.fn(async () => ({ services: [SERVICE_A] })),
      getServiceDetail: vi.fn(async () => DETAIL_A),
      getMetricSummary: vi.fn(
        async (serviceId): Promise<MetricSummaryResponse> => ({
          serviceId,
          windowMs: 300_000,
          from: toServerTimestamp(new Date('2026-10-04T11:55:00.000Z')),
          to: toServerTimestamp(new Date('2026-10-04T12:00:00.000Z')),
          metrics: [
            {
              metric: 'latency_ms',
              count: 4,
              min: 20,
              max: 180,
              avg: 95,
              p95: 180,
              latestValue: 110,
              latestEventTimestamp: toServerTimestamp(new Date('2026-10-04T11:59:50.000Z')),
            },
          ],
        }),
      ),
      createMetricRule,
      deleteMetricRule,
    });

    render(<App client={client} />);

    expect(await screen.findByText('95')).toBeDefined();
    expect(screen.getByText('110')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Add rule' }));
    fireEvent.change(screen.getByLabelText('Metric'), { target: { value: 'latency-ms' } });
    expect(screen.getByText(/has not been seen in recent telemetry/)).toBeDefined();

    fireEvent.change(screen.getByLabelText('Metric'), { target: { value: 'latency_ms' } });
    fireEvent.change(screen.getByLabelText('Threshold'), { target: { value: '250' } });
    fireEvent.change(screen.getByLabelText('Min samples'), { target: { value: '2' } });
    expect(
      screen.getByText(/Average latency_ms above 250 over 5 minutes, with at least 2 samples/),
    ).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));

    await waitFor(() => {
      expect(createMetricRule).toHaveBeenCalledWith(SERVICE_A.id, {
        metric: 'latency_ms',
        operator: 'gt',
        threshold: 250,
        windowMs: 300_000,
        minSamples: 2,
      });
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() => {
      expect(deleteMetricRule).toHaveBeenCalledWith(SERVICE_A.id, 'rul_aaaaaaaaaaaaaaaaa');
    });
  });

  it('displays upstream root-cause impact and renders the Dependencies view', async () => {
    const client = fakeClient({
      listServices: vi.fn(async () => ({ services: [SERVICE_A, SERVICE_B] })),
      getServiceDetail: vi.fn(async () => DETAIL_A),
      getServiceImpact: vi.fn(
        async (serviceId): Promise<ServiceImpactResponse> => ({
          serviceId,
          upstream: [
            {
              id: SERVICE_B.id,
              name: SERVICE_B.name,
              status: 'stale',
              openIncidentCount: 1,
            },
          ],
          downstream: [],
          affectedUpstream: [
            {
              id: SERVICE_B.id,
              name: SERVICE_B.name,
              status: 'stale',
              openIncidentCount: 1,
            },
          ],
        }),
      ),
      getDependencyGraph: vi.fn(
        async (): Promise<DependencyGraphResponse> => ({
          nodes: [
            { id: SERVICE_A.id, name: SERVICE_A.name, status: 'healthy', openIncidentCount: 0 },
            { id: SERVICE_B.id, name: SERVICE_B.name, status: 'stale', openIncidentCount: 1 },
          ],
          edges: [
            {
              serviceId: SERVICE_A.id,
              dependsOnServiceId: SERVICE_B.id,
              createdAt: toServerTimestamp(new Date('2026-10-04T12:00:00.000Z')),
            },
          ],
        }),
      ),
    });

    render(<App client={client} />);

    expect(await screen.findByText(/Potential upstream cause:/)).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Dependencies' }));
    expect(await screen.findByRole('heading', { name: 'Service dependencies' })).toBeDefined();
    expect(await screen.findByRole('img', { name: 'Service dependency topology diagram' })).toBeDefined();

    // Selecting a node shows explicit Depends on and Affected downstream context
    fireEvent.click(screen.getByRole('button', { name: `Inspect dependency context for ${SERVICE_A.name}` }));
    const selectionCard = await screen.findByLabelText('Selected dependency node');
    expect(selectionCard.textContent).toContain('Depends on');
    expect(selectionCard.textContent).toContain(SERVICE_B.name);
    expect(selectionCard.textContent).toContain('Affected downstream');
  });

  it('prompts for operator sign-in when auth is enabled and enters dashboard after valid token', async () => {
    let authed = false;
    const onAuthTokenChange = vi.fn((token: string | null) => {
      authed = token === 'valid-operator-token';
    });

    const client = fakeClient({
      getAuthStatus: vi.fn(
        async (): Promise<AuthStatusResponse> =>
          authed
            ? { authEnabled: true, authenticated: true, role: 'operator' }
            : { authEnabled: true, authenticated: false },
      ),
      listServices: vi.fn(async () => ({ services: [SERVICE_A] })),
      getServiceDetail: vi.fn(async () => DETAIL_A),
    });

    render(<App client={client} onAuthTokenChange={onAuthTokenChange} />);

    expect(await screen.findByRole('heading', { name: 'Operator sign in' })).toBeDefined();

    fireEvent.change(screen.getByLabelText('Operator token'), {
      target: { value: 'valid-operator-token' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('heading', { name: 'payment-api' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeDefined();
  });

  it('toggles between light and dark themes on the document root', () => {
    render(<App client={fakeClient()} />);

    expect(document.documentElement.dataset['theme']).toBe('light');
    fireEvent.click(screen.getByRole('button', { name: 'Switch to dark theme' }));
    expect(document.documentElement.dataset['theme']).toBe('dark');
    fireEvent.click(screen.getByRole('button', { name: 'Switch to light theme' }));
    expect(document.documentElement.dataset['theme']).toBe('light');
  });

  it('loads authoritative service statuses on entry, keeps METRIC_THRESHOLD separate from stale status, and reconciles after reconnect', async () => {
    let handlers: RealtimeHandlers | undefined;
    const listServices = vi.fn(async () => ({ services: [SERVICE_A, SERVICE_B] }));
    const getDependencyGraph = vi.fn(
      async (): Promise<DependencyGraphResponse> => ({
        nodes: [
          { id: SERVICE_A.id, name: SERVICE_A.name, status: 'healthy', openIncidentCount: 0 },
          { id: SERVICE_B.id, name: SERVICE_B.name, status: 'stale', openIncidentCount: 2 },
        ],
        edges: [],
      }),
    );

    const client = fakeClient({
      listServices,
      getDependencyGraph,
      getServiceDetail: vi.fn(
        async (): Promise<ServiceDetailResponse> => ({
          service: SERVICE_A,
          status: 'healthy',
        }),
      ),
    });

    render(
      <App
        client={client}
        connectRealtime={(h) => {
          handlers = h;
          return { send: vi.fn(), close: vi.fn() };
        }}
      />,
    );

    const summary = await screen.findByLabelText('System summary');
    await waitFor(() => {
      expect(summary.textContent).toContain('2 services');
      expect(summary.textContent).toContain('1 healthy');
      expect(summary.textContent).toContain('1 stale');
      expect(summary.textContent).toContain('0 awaiting');
      expect(summary.textContent).toContain('2 open incidents');
    });

    // A METRIC_THRESHOLD incident on SERVICE_A must NOT mark SERVICE_A as stale
    act(() => {
      handlers?.onStatusChange('connected');
      handlers?.onMessage({
        type: 'incident.opened',
        serverTime: toServerTimestamp(1_700_000_050_000),
        incident: {
          id: 'inc_33333333333333333',
          serviceId: SERVICE_A.id,
          incidentType: 'METRIC_THRESHOLD',
          status: 'open',
          openedAt: 1_700_000_050_000,
          resolvedAt: null,
        },
      });
    });

    expect(summary.textContent).toContain('1 healthy');
    expect(summary.textContent).toContain('1 stale');
    expect(summary.textContent).toContain('3 open incidents');

    // Reconnecting -> connected reconciles overview with the server
    const callsBeforeReconnect = listServices.mock.calls.length;
    act(() => {
      handlers?.onStatusChange('reconnecting');
      handlers?.onStatusChange('connected');
    });

    await waitFor(() => {
      expect(listServices.mock.calls.length).toBeGreaterThan(callsBeforeReconnect);
    });
  });

  it('deduplicates services when both POST /services response and service.registered WebSocket event arrive', async () => {
    let handlers: RealtimeHandlers | undefined;
    const created: ServiceRegistrationResponse = {
      id: 'svc_ddddddddddddddddd',
      name: 'orders-api',
      createdAt: toServerTimestamp(new Date('2026-10-04T12:10:00.000Z')),
    };

    const client = fakeClient({
      listServices: vi.fn(async () => ({ services: [] })),
      createService: vi.fn(async () => {
        // Simulate WebSocket broadcast arriving before or alongside the HTTP response
        handlers?.onMessage({
          type: 'service.registered',
          serverTime: toServerTimestamp(1_700_000_000_000),
          service: created,
        });
        return created;
      }),
      getServiceDetail: vi.fn(
        async (): Promise<ServiceDetailResponse> => ({
          service: created,
          status: 'unknown',
        }),
      ),
    });

    render(
      <App
        client={client}
        connectRealtime={(h) => {
          handlers = h;
          return { send: vi.fn(), close: vi.fn() };
        }}
      />,
    );

    await screen.findByText('No services registered yet.');
    fireEvent.click(screen.getByRole('button', { name: 'Register service' }));
    fireEvent.change(screen.getByLabelText('Service name'), { target: { value: 'orders-api' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create service' }));

    expect(await screen.findByRole('heading', { name: 'orders-api' })).toBeDefined();
    expect(screen.getByText('1 registered service')).toBeDefined();
    expect(document.querySelectorAll('.service-list-item')).toHaveLength(1);
    expect(screen.getAllByText(created.id)).toHaveLength(1); // shown in detail card only
  });

  it('shows auth-aware heartbeat setup command and only marks Copied after clipboard write succeeds', async () => {
    const writeText = vi
      .fn<(text: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error('Clipboard blocked'))
      .mockResolvedValueOnce(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const client = fakeClient({
      getAuthStatus: vi.fn(
        async (): Promise<AuthStatusResponse> => ({
          authEnabled: true,
          authenticated: true,
          role: 'operator',
        }),
      ),
      listServices: vi.fn(async () => ({ services: [SERVICE_B] })),
      getServiceDetail: vi.fn(
        async (): Promise<ServiceDetailResponse> => ({
          service: SERVICE_B,
          status: 'unknown',
        }),
      ),
    });

    render(<App client={client} />);

    const setupRegion = await screen.findByRole('region', { name: 'Service setup' });
    const displayedCommand = setupRegion.querySelector('pre code')?.textContent ?? '';
    expect(displayedCommand).toContain('-H "Authorization: Bearer <SERVICE_TOKEN>"');
    expect(setupRegion.textContent).toContain('Replace <SERVICE_TOKEN>');

    // First click rejects -> button must NOT report Copied
    fireEvent.click(screen.getByRole('button', { name: 'Copy setup command' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('button', { name: 'Copied' })).toBeNull();

    // Second click resolves -> button reports Copied and copied text matches displayed command
    fireEvent.click(screen.getByRole('button', { name: 'Copy setup command' }));
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeDefined();
    expect(writeText).toHaveBeenLastCalledWith(displayedCommand);
  });

  it('shows heartbeat setup command without Authorization header when auth is disabled', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const client = fakeClient({
      listServices: vi.fn(async () => ({ services: [SERVICE_B] })),
      getServiceDetail: vi.fn(
        async (): Promise<ServiceDetailResponse> => ({
          service: SERVICE_B,
          status: 'unknown',
        }),
      ),
    });

    render(<App client={client} />);

    const setupRegion = await screen.findByRole('region', { name: 'Service setup' });
    const displayedCommand = setupRegion.querySelector('pre code')?.textContent ?? '';
    expect(displayedCommand).not.toContain('Authorization');
    expect(displayedCommand).toContain(`/services/${SERVICE_B.id}/heartbeats`);

    fireEvent.click(screen.getByRole('button', { name: 'Copy setup command' }));
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeDefined();
    expect(writeText).toHaveBeenCalledWith(displayedCommand);
  });

  it('distinguishes stored telemetry from live telemetry and expires live status when freshness passes', async () => {
    const oldSampleTs = Date.now() - 5 * 60_000;
    const oldClient = fakeClient({
      listServices: vi.fn(async () => ({ services: [SERVICE_A] })),
      getServiceDetail: vi.fn(
        async (): Promise<ServiceDetailResponse> => ({
          service: SERVICE_A,
          latestHeartbeat: { receivedAt: toServerTimestamp(Date.now()) },
          status: 'healthy',
        }),
      ),
      listMeasurements: vi.fn(async () => ({
        measurements: [
          {
            id: 'msr_old_1',
            serviceId: SERVICE_A.id,
            metric: 'latency_ms',
            value: 80,
            eventTimestamp: toServerTimestamp(oldSampleTs),
            receivedAt: toServerTimestamp(oldSampleTs),
          },
        ],
      })),
    });

    const { unmount } = render(<App client={oldClient} />);
    expect(await screen.findByText(/Telemetry received — latest service sample/)).toBeDefined();
    expect(screen.getByText(/Last latency_ms sample:/)).toBeDefined();
    expect(screen.queryByText(/Receiving live measurements/)).toBeNull();
    unmount();

    // Fresh sample starts as "Receiving live measurements", expires after 60s,
    // and continues advancing its displayed age on the periodic timer.
    vi.useFakeTimers();
    try {
      const baseNow = Date.parse('2026-10-04T12:00:00.000Z');
      vi.setSystemTime(baseNow);

      const freshClient = fakeClient({
        listServices: vi.fn(async () => ({ services: [SERVICE_A] })),
        getServiceDetail: vi.fn(
          async (): Promise<ServiceDetailResponse> => ({
            service: SERVICE_A,
            latestHeartbeat: { receivedAt: toServerTimestamp(baseNow) },
            status: 'healthy',
          }),
        ),
        listMeasurements: vi.fn(async () => ({
          measurements: [
            {
              id: 'msr_fresh_1',
              serviceId: SERVICE_A.id,
              metric: 'latency_ms',
              value: 45,
              eventTimestamp: toServerTimestamp(baseNow - 5_000),
              receivedAt: toServerTimestamp(baseNow - 5_000),
            },
          ],
        })),
      });

      render(<App client={freshClient} />);

      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(
        screen.getByText(/Receiving live measurements — latest service sample 5s ago/),
      ).toBeDefined();

      await act(async () => {
        vi.advanceTimersByTime(56_000);
      });

      expect(screen.getByText(/Telemetry received — latest service sample 1m ago/)).toBeDefined();
      expect(screen.queryByText(/Receiving live measurements/)).toBeNull();

      await act(async () => {
        vi.advanceTimersByTime(65_000);
      });

      expect(screen.getByText(/Telemetry received — latest service sample 2m ago/)).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('navigates from incident detail to the affected service heartbeat or metrics section and moves focus', async () => {
    const metricIncident: IncidentResponse & { readonly metric?: string } = {
      id: 'inc_44444444444444444',
      serviceId: SERVICE_B.id,
      incidentType: 'METRIC_THRESHOLD',
      status: 'open',
      openedAt: Date.parse('2026-10-04T11:58:00.000Z'),
      resolvedAt: null,
      metric: 'error_rate',
    };

    const client = fakeClient({
      listServices: vi.fn(async () => ({ services: [SERVICE_A, SERVICE_B] })),
      getServiceDetail: vi.fn(
        async (serviceId: string): Promise<ServiceDetailResponse> => ({
          service: serviceId === SERVICE_B.id ? SERVICE_B : SERVICE_A,
          status: 'stale',
        }),
      ),
      listMeasurements: vi.fn(async (serviceId: string) => ({
        measurements:
          serviceId === SERVICE_B.id
            ? [
                {
                  id: 'msr_b_1',
                  serviceId: SERVICE_B.id,
                  metric: 'latency_ms',
                  value: 90,
                  eventTimestamp: toServerTimestamp(Date.parse('2026-10-04T11:59:00.000Z')),
                  receivedAt: toServerTimestamp(Date.parse('2026-10-04T11:59:00.000Z')),
                },
              ]
            : [],
      })),
      listIncidents: vi.fn(async () => ({ incidents: [INCIDENT_RESOLVED, metricIncident] })),
      getIncident: vi.fn(async (id: string) =>
        id === metricIncident.id ? metricIncident : INCIDENT_RESOLVED,
      ),
    });

    render(<App client={client} />);

    // Starts on SERVICE_A
    expect(await screen.findByRole('heading', { name: 'payment-api' })).toBeDefined();

    // Jump to SERVICE_B heartbeat section from SERVICE_STALE incident
    fireEvent.click(screen.getByRole('button', { name: /Incidents/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'auth-service — Stale heartbeat' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Inspect service heartbeat' }));

    expect(await screen.findByRole('heading', { name: 'auth-service' })).toBeDefined();
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByLabelText('Service heartbeat status'));
    });

    // Jump to SERVICE_B metrics section from METRIC_THRESHOLD incident with unavailable metric
    fireEvent.click(screen.getByRole('button', { name: /Incidents/ }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'auth-service — Metric threshold breached' }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Inspect service metrics' }));

    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByLabelText('Service telemetry and charts'));
    });
    expect(
      screen.getByText(/Metric "error_rate" is not present in recent telemetry/),
    ).toBeDefined();
  });

  it('still focuses the telemetry section when navigating from an incident for another service whose measurements request fails', async () => {
    const metricIncident: IncidentResponse = {
      id: 'inc_55555555555555555',
      serviceId: SERVICE_B.id,
      incidentType: 'METRIC_THRESHOLD',
      status: 'open',
      openedAt: Date.parse('2026-10-04T11:58:00.000Z'),
      resolvedAt: null,
    };

    const client = fakeClient({
      listServices: vi.fn(async () => ({ services: [SERVICE_A, SERVICE_B] })),
      getServiceDetail: vi.fn(
        async (serviceId: string): Promise<ServiceDetailResponse> => ({
          service: serviceId === SERVICE_B.id ? SERVICE_B : SERVICE_A,
          status: 'healthy',
        }),
      ),
      listMeasurements: vi.fn(async (serviceId: string) => {
        if (serviceId === SERVICE_B.id) {
          throw new ApiRequestError('Measurements store unavailable', {
            code: 'INTERNAL_ERROR',
            status: 500,
          });
        }
        return { measurements: [] };
      }),
      listIncidents: vi.fn(async () => ({ incidents: [metricIncident] })),
      getIncident: vi.fn(async () => metricIncident),
    });

    render(<App client={client} />);

    // Initially viewing SERVICE_A
    expect(await screen.findByRole('heading', { name: 'payment-api' })).toBeDefined();

    // Navigate from SERVICE_B's incident detail to its metrics section while measurements fail
    fireEvent.click(screen.getByRole('button', { name: /Incidents/ }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'auth-service — Metric threshold breached' }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Inspect service metrics' }));

    expect(await screen.findByRole('heading', { name: 'auth-service' })).toBeDefined();
    expect(await screen.findByText('Measurements store unavailable')).toBeDefined();
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByLabelText('Service telemetry and charts'));
    });
  });

  it('updates service-wide freshness independently when a filtered telemetry request fails', async () => {
    const now = Date.now();
    const client = fakeClient({
      listServices: vi.fn(async () => ({ services: [SERVICE_A] })),
      getServiceDetail: vi.fn(
        async (): Promise<ServiceDetailResponse> => ({
          service: SERVICE_A,
          latestHeartbeat: { receivedAt: toServerTimestamp(now) },
          status: 'healthy',
        }),
      ),
      listMeasurements: vi.fn(async (_serviceId: string, query?: { metric?: string; limit?: number }) => {
        if (query?.metric === 'cpu_pct') {
          throw new ApiRequestError('Filtered metric query failed', {
            code: 'INTERNAL_ERROR',
            status: 500,
          });
        }
        // Unfiltered probe (limit: 1) returns a fresh sample even while filtered query fails
        if (query?.limit === 1) {
          return {
            measurements: [
              {
                id: 'msr_live_probe',
                serviceId: SERVICE_A.id,
                metric: 'latency_ms',
                value: 30,
                eventTimestamp: toServerTimestamp(now - 2_000),
                receivedAt: toServerTimestamp(now - 2_000),
              },
            ],
          };
        }
        // Initial unfiltered load had an old sample
        return {
          measurements: [
            {
              id: 'msr_old_initial',
              serviceId: SERVICE_A.id,
              metric: 'latency_ms',
              value: 30,
              eventTimestamp: toServerTimestamp(now - 10 * 60_000),
              receivedAt: toServerTimestamp(now - 10 * 60_000),
            },
          ],
        };
      }),
    });

    render(<App client={client} />);

    expect(await screen.findByText(/Telemetry received — latest service sample/)).toBeDefined();

    // Apply a metric filter whose filtered request fails while the parallel freshness probe succeeds
    fireEvent.change(screen.getByLabelText('Filter by metric name'), {
      target: { value: 'cpu_pct' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    expect(await screen.findByText('Filtered metric query failed')).toBeDefined();
    expect(
      await screen.findByText(/Receiving live measurements — latest service sample/),
    ).toBeDefined();
  });

  it('preserves manual chart metric selection across live refreshes after incident-driven preselection', async () => {
    let handlers: RealtimeHandlers | undefined;
    const now = Date.now();
    const metricIncident: IncidentResponse & { readonly metric?: string } = {
      id: 'inc_66666666666666666',
      serviceId: SERVICE_A.id,
      incidentType: 'METRIC_THRESHOLD',
      status: 'open',
      openedAt: now - 30_000,
      resolvedAt: null,
      metric: 'latency_ms',
    };

    const initialSamples = [
      {
        id: 'msr_lat_1',
        serviceId: SERVICE_A.id,
        metric: 'latency_ms',
        value: 250,
        eventTimestamp: toServerTimestamp(now - 20_000),
        receivedAt: toServerTimestamp(now - 20_000),
      },
      {
        id: 'msr_err_1',
        serviceId: SERVICE_A.id,
        metric: 'error_rate',
        value: 0.05,
        eventTimestamp: toServerTimestamp(now - 15_000),
        receivedAt: toServerTimestamp(now - 15_000),
      },
    ];

    const refreshedSamples = [
      ...initialSamples,
      {
        id: 'msr_lat_2',
        serviceId: SERVICE_A.id,
        metric: 'latency_ms',
        value: 280,
        eventTimestamp: toServerTimestamp(now - 5_000),
        receivedAt: toServerTimestamp(now - 5_000),
      },
    ];

    let refreshCount = 0;
    const client = fakeClient({
      listServices: vi.fn(async () => ({ services: [SERVICE_A] })),
      getServiceDetail: vi.fn(
        async (): Promise<ServiceDetailResponse> => ({
          service: SERVICE_A,
          latestHeartbeat: { receivedAt: toServerTimestamp(now) },
          status: 'healthy',
        }),
      ),
      listMeasurements: vi.fn(async () => {
        refreshCount += 1;
        return { measurements: refreshCount > 2 ? refreshedSamples : initialSamples };
      }),
      listIncidents: vi.fn(async () => ({ incidents: [metricIncident] })),
      getIncident: vi.fn(async () => metricIncident),
    });

    render(
      <App
        client={client}
        connectRealtime={(h) => {
          handlers = h;
          return { send: vi.fn(), close: vi.fn() };
        }}
      />,
    );

    expect(await screen.findByRole('heading', { name: 'payment-api' })).toBeDefined();

    // Open incident for latency_ms -> chart preselects latency_ms
    fireEvent.click(screen.getByRole('button', { name: /Incidents/ }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'payment-api — Metric threshold breached' }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Inspect service metrics' }));

    expect(
      await screen.findByRole('img', { name: /Time-series chart for latency_ms/ }),
    ).toBeDefined();

    // Operator manually switches chart to error_rate
    fireEvent.click(screen.getByRole('button', { name: 'error_rate' }));
    expect(
      await screen.findByRole('img', { name: /Time-series chart for error_rate/ }),
    ).toBeDefined();

    // Live measurement arrives -> triggers refresh; chart must STAY on error_rate
    act(() => {
      handlers?.onMessage({
        type: 'measurement.created',
        serverTime: toServerTimestamp(now),
        measurement: refreshedSamples[2]!,
      });
    });

    await waitFor(() => {
      expect(refreshCount).toBeGreaterThanOrEqual(3);
    });
    expect(
      await screen.findByRole('img', { name: /Time-series chart for error_rate/ }),
    ).toBeDefined();
  });

  it('configures incident webhook notifications and displays delivery outcomes including failures', async () => {
    const updateNotificationConfig = vi.fn(
      async (payload: { webhookUrl: string; enabled: boolean }) => ({
        webhookUrl: payload.webhookUrl,
        enabled: payload.enabled,
        updatedAt: toServerTimestamp(new Date('2026-10-04T12:05:00.000Z')),
      }),
    );
    const sendTestNotification = vi.fn(async () => ({
      delivery: {
        id: 'dlv_fail_1',
        eventType: 'test' as const,
        incidentId: null,
        serviceId: null,
        targetUrl: 'https://hooks.example.com/fail',
        status: 'failed' as const,
        httpStatus: 503,
        errorMessage: 'HTTP 503',
        attemptedAt: toServerTimestamp(new Date('2026-10-04T12:06:00.000Z')),
      },
    }));

    const client = fakeClient({
      updateNotificationConfig,
      sendTestNotification,
    });

    render(<App client={client} />);

    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
    expect(await screen.findByRole('heading', { name: 'Incident notifications' })).toBeDefined();

    fireEvent.change(screen.getByLabelText('Webhook URL'), {
      target: { value: 'https://hooks.example.com/fail' },
    });
    fireEvent.click(screen.getByLabelText('Enable incident webhook delivery'));
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));

    expect(await screen.findByText('Notification settings saved.')).toBeDefined();
    expect(updateNotificationConfig).toHaveBeenCalledWith({
      webhookUrl: 'https://hooks.example.com/fail',
      enabled: true,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Send test notification' }));
    expect(await screen.findByText(/Test notification failed: HTTP 503/)).toBeDefined();
    expect(screen.getByTestId('notification-deliveries-table').textContent).toContain('Failed');
    expect(screen.getByTestId('notification-deliveries-table').textContent).toContain('HTTP 503');
  });

  it('mutes notifications for a service, displays expiry, and allows ending early', async () => {
    const createServiceMute = vi.fn(async (serviceId: string, payload: { mutedUntil: number; reason?: string }) => ({
      mute: {
        id: 'mut_1',
        serviceId,
        mutedUntil: toServerTimestamp(payload.mutedUntil),
        ...(payload.reason !== undefined ? { reason: payload.reason } : {}),
        createdAt: toServerTimestamp(Date.now()),
        endedAt: null,
      },
    }));
    const endServiceMute = vi.fn(async () => ({ mute: null }));

    const client = fakeClient({
      listServices: vi.fn(async () => ({ services: [SERVICE_A] })),
      getServiceDetail: vi.fn(async () => DETAIL_A),
      createServiceMute,
      endServiceMute,
    });

    render(<App client={client} />);
    expect(await screen.findByRole('heading', { name: 'payment-api' })).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Mute notifications' }));
    fireEvent.change(screen.getByLabelText('Maintenance reason (optional)'), {
      target: { value: 'Rolling deploy' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Start mute' }));

    const banner = await screen.findByTestId('active-mute-banner');
    expect(banner.textContent).toContain('Notifications muted');
    expect(banner.textContent).toContain('Rolling deploy');
    expect(createServiceMute).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'End mute early' }));
    await waitFor(() => {
      expect(screen.queryByTestId('active-mute-banner')).toBeNull();
    });
    expect(endServiceMute).toHaveBeenCalledWith(SERVICE_A.id);
  });

  it('shows deployment change markers on the chart only when in range and in the incident timeline', async () => {
    const t0 = Date.parse('2026-10-04T11:50:00.000Z');
    const tMid = Date.parse('2026-10-04T11:54:00.000Z');
    const tEnd = Date.parse('2026-10-04T11:58:00.000Z');
    const tOld = Date.parse('2026-10-04T09:00:00.000Z');

    const inRangeMarker = {
      id: 'mrk_in_range',
      serviceId: SERVICE_A.id,
      kind: 'deployment' as const,
      title: 'Deploy v2.4.0',
      version: 'v2.4.0',
      timestamp: toServerTimestamp(tMid),
      createdAt: toServerTimestamp(tMid),
    };
    const outOfRangeMarker = {
      id: 'mrk_out_of_range',
      serviceId: SERVICE_A.id,
      kind: 'config' as const,
      title: 'Old config tweak',
      timestamp: toServerTimestamp(tOld),
      createdAt: toServerTimestamp(tOld),
    };

    const client = fakeClient({
      listServices: vi.fn(async () => ({ services: [SERVICE_A] })),
      getServiceDetail: vi.fn(async () => DETAIL_A),
      listMeasurements: vi.fn(async () => ({
        measurements: [
          {
            id: 'm1',
            serviceId: SERVICE_A.id,
            metric: 'latency_ms',
            value: 50,
            eventTimestamp: toServerTimestamp(t0),
            receivedAt: toServerTimestamp(t0),
          },
          {
            id: 'm2',
            serviceId: SERVICE_A.id,
            metric: 'latency_ms',
            value: 320,
            eventTimestamp: toServerTimestamp(tEnd),
            receivedAt: toServerTimestamp(tEnd),
          },
        ],
      })),
      listChangeMarkers: vi.fn(async (_serviceId, query) => {
        const all = [inRangeMarker, outOfRangeMarker];
        return {
          markers: all.filter(
            (m) =>
              (query?.from === undefined || m.timestamp >= query.from) &&
              (query?.to === undefined || m.timestamp <= query.to),
          ),
        };
      }),
      listIncidents: vi.fn(async () => ({ incidents: [INCIDENT_OPEN] })),
      getIncident: vi.fn(async () => INCIDENT_OPEN),
    });

    render(<App client={client} />);

    // In-range marker appears on the metric chart; out-of-range marker is excluded
    const chartMarkers = await screen.findByTestId('chart-change-markers');
    expect(chartMarkers.textContent).toContain('Deploy v2.4.0');
    expect(chartMarkers.textContent).not.toContain('Old config tweak');

    // Open the incident and confirm the deployment marker appears in the incident timeline
    fireEvent.click(screen.getByRole('button', { name: /Incidents/ }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'payment-api — Stale heartbeat' }),
    );
    const timeline = await screen.findByLabelText('Incident recovery timeline');
    expect(timeline.textContent).toContain('Deployment: Deploy v2.4.0 (v2.4.0)');
  });

  it('restores service, metric, and time window from URL and supports popstate Back/Forward', async () => {
    const t0 = Date.parse('2026-10-04T11:50:00.000Z');
    window.history.replaceState(
      null,
      '',
      `/?service=${SERVICE_B.id}&metric=error_rate&window=1h`,
    );

    const detailB: ServiceDetailResponse = {
      service: SERVICE_B,
      latestHeartbeat: { receivedAt: toServerTimestamp(t0) },
      status: 'healthy',
    };
    const getMetricSummary = vi.fn(async (serviceId: string, query?: { windowMs?: number }) => ({
      serviceId,
      windowMs: query?.windowMs ?? 300_000,
      from: toServerTimestamp(t0 - 3_600_000),
      to: toServerTimestamp(t0),
      metrics: [],
    }));

    const client = fakeClient({
      listServices: vi.fn(async () => ({ services: [SERVICE_A, SERVICE_B] })),
      getServiceDetail: vi.fn(async (id: string) => (id === SERVICE_B.id ? detailB : DETAIL_A)),
      getMetricSummary,
      listMeasurements: vi.fn(async (id: string) => ({
        measurements: [
          {
            id: `${id}-m1`,
            serviceId: id,
            metric: 'latency_ms',
            value: 120,
            eventTimestamp: toServerTimestamp(t0),
            receivedAt: toServerTimestamp(t0),
          },
          {
            id: `${id}-m2`,
            serviceId: id,
            metric: 'error_rate',
            value: 0.05,
            eventTimestamp: toServerTimestamp(t0),
            receivedAt: toServerTimestamp(t0),
          },
        ],
      })),
    });

    render(<App client={client} />);

    // Restores SERVICE_B, error_rate chart, and 1h rollup window
    expect(await screen.findByRole('heading', { name: 'auth-service' })).toBeDefined();
    expect(
      await screen.findByRole('img', { name: /Time-series chart for error_rate/ }),
    ).toBeDefined();
    await waitFor(() => {
      expect(getMetricSummary).toHaveBeenCalledWith(
        SERVICE_B.id,
        { windowMs: 3_600_000 },
        expect.any(AbortSignal),
      );
    });

    // Simulate browser Back/Forward via popstate to Incidents view
    act(() => {
      window.history.pushState(null, '', '/?view=incidents');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(await screen.findByRole('heading', { name: 'Incident history' })).toBeDefined();
  });

  it('shows a clear recovery path when the URL contains an invalid service or incident ID', async () => {
    window.history.replaceState(null, '', '/?service=svc_missing_000000000');

    const client = fakeClient({
      listServices: vi.fn(async () => ({ services: [SERVICE_A] })),
      getServiceDetail: vi.fn(async () => DETAIL_A),
      getIncident: vi.fn(async () => {
        throw new ApiRequestError('Incident not found', { code: 'NOT_FOUND', status: 404 });
      }),
    });

    render(<App client={client} />);

    const banner = await screen.findByTestId('invalid-link-banner');
    expect(banner.textContent).toContain('svc_missing_000000000');
    fireEvent.click(screen.getByRole('button', { name: 'Return to overview' }));
    expect(await screen.findByRole('heading', { name: 'payment-api' })).toBeDefined();

    // Navigate to an invalid incident link via popstate
    act(() => {
      window.history.pushState(null, '', '/?view=incidents&incident=inc_missing_000000000');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    const recovery = await screen.findByTestId('incident-error-recovery');
    expect(recovery.textContent).toContain('Incident not found');
    fireEvent.click(screen.getByRole('button', { name: 'View all incidents' }));
    await waitFor(() => {
      expect(screen.queryByTestId('incident-error-recovery')).toBeNull();
    });
  });

  it('shows a calm-system state when healthy and surfaces active issues above the fold to open incidents directly', async () => {
    // 1. Calm system
    const calmClient = fakeClient({
      listServices: vi.fn(async () => ({ services: [SERVICE_A] })),
      getDependencyGraph: vi.fn(async () => ({
        nodes: [{ id: SERVICE_A.id, name: SERVICE_A.name, status: 'healthy' as const, openIncidentCount: 0 }],
        edges: [],
      })),
      getServiceDetail: vi.fn(async () => ({
        service: SERVICE_A,
        latestHeartbeat: { receivedAt: toServerTimestamp(Date.now()) },
        status: 'healthy' as const,
      })),
      listIncidents: vi.fn(async () => ({ incidents: [] })),
    });

    const { unmount } = render(<App client={calmClient} />);
    expect(await screen.findByTestId('calm-system-state')).toBeDefined();
    expect(screen.getByTestId('calm-system-state').textContent).toContain('All systems calm');
    unmount();

    // 2. Active incident above the fold -> click Open incident
    const activeClient = fakeClient({
      listServices: vi.fn(async () => ({ services: [SERVICE_A] })),
      getServiceDetail: vi.fn(async () => DETAIL_A),
      listIncidents: vi.fn(async () => ({ incidents: [INCIDENT_OPEN] })),
      getIncident: vi.fn(async () => INCIDENT_OPEN),
    });

    render(<App client={activeClient} />);
    const panel = await screen.findByTestId('active-issues-panel');
    expect(panel.textContent).toContain('payment-api');
    expect(panel.textContent).toContain('Active incidents (1)');

    fireEvent.click(screen.getByRole('button', { name: 'Investigate' }));
    expect(await screen.findByRole('heading', { name: 'Incident detail' })).toBeDefined();
  });

  it('leads service rows with name, health, heartbeat age, and open incidents, and restores focus on narrow back navigation', async () => {
    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn((query: string) => ({
      matches: query.includes('max-width: 960px'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia;

    try {
      const now = Date.now();
      const client = fakeClient({
        listServices: vi.fn(async () => ({ services: [SERVICE_A, SERVICE_B] })),
        getDependencyGraph: vi.fn(async () => ({
          nodes: [
            {
              id: SERVICE_A.id,
              name: SERVICE_A.name,
              status: 'healthy' as const,
              openIncidentCount: 1,
              lastHeartbeatAt: toServerTimestamp(now - 10_000),
            },
            {
              id: SERVICE_B.id,
              name: SERVICE_B.name,
              status: 'unknown' as const,
              openIncidentCount: 0,
              lastHeartbeatAt: null,
            },
          ],
          edges: [],
        })),
        getServiceDetail: vi.fn(async () => DETAIL_A),
      });

      render(<App client={client} />);

      // On narrow screen without deep link, starts in list view; table rows omit raw service IDs
      const rowA = await screen.findByRole('button', { name: 'payment-api' });
      const rowEl = rowA.closest('tr')!;
      expect(rowEl.textContent).toContain('1 open');
      expect(rowEl.textContent).not.toContain(SERVICE_A.id);

      // Opening service enters focused detail view with full service ID + Back to services
      fireEvent.click(rowA);
      expect(await screen.findByRole('button', { name: '← Back to services' })).toBeDefined();
      expect(screen.getByText(SERVICE_A.id)).toBeDefined();

      // Returning to list restores keyboard focus onto the opened service row
      fireEvent.click(screen.getByRole('button', { name: '← Back to services' }));
      const rowAAgain = await screen.findByRole('button', { name: 'payment-api' });
      expect(document.activeElement).toBe(rowAAgain);
    } finally {
      window.matchMedia = origMatchMedia;
    }
  });

  it('shows inferred metric units, rule thresholds, incident markers, and an expandable raw samples table', async () => {
    const t0 = Date.parse('2026-10-04T11:50:00.000Z');
    const tInc = Date.parse('2026-10-04T11:55:00.000Z');
    const tEnd = Date.parse('2026-10-04T11:58:00.000Z');

    const client = fakeClient({
      listServices: vi.fn(async () => ({ services: [SERVICE_A] })),
      getServiceDetail: vi.fn(async () => DETAIL_A),
      listMetricRules: vi.fn(async () => ({
        rules: [
          {
            id: 'rul_lat',
            serviceId: SERVICE_A.id,
            metric: 'latency_ms',
            operator: 'gt' as const,
            threshold: 200,
            windowMs: 300_000,
            minSamples: 1,
            createdAt: toServerTimestamp(t0),
          },
        ],
      })),
      listIncidents: vi.fn(async () => ({
        incidents: [
          {
            id: 'inc_chart_1',
            serviceId: SERVICE_A.id,
            incidentType: 'METRIC_THRESHOLD' as const,
            status: 'open' as const,
            openedAt: tInc,
            resolvedAt: null,
          },
        ],
      })),
      listMeasurements: vi.fn(async () => ({
        measurements: [
          {
            id: 'm_1',
            serviceId: SERVICE_A.id,
            metric: 'latency_ms',
            value: 120,
            eventTimestamp: toServerTimestamp(t0),
            receivedAt: toServerTimestamp(t0),
          },
          {
            id: 'm_2',
            serviceId: SERVICE_A.id,
            metric: 'latency_ms',
            value: 340,
            eventTimestamp: toServerTimestamp(tEnd),
            receivedAt: toServerTimestamp(tEnd),
          },
        ],
      })),
    });

    render(<App client={client} />);

    // Chart displays inferred ms unit, applicable threshold, and incident marker
    expect(
      await screen.findByRole('img', { name: /Time-series chart for latency_ms \(ms\)/ }),
    ).toBeDefined();
    expect(screen.getByTestId('chart-thresholds').textContent).toContain('Threshold: avg > 200 ms');
    expect(screen.getByTestId('chart-incident-markers').textContent).toContain('Incident opened');

    // Raw samples table is collapsed by default and expands via button toggle
    const toggle = screen.getByRole('button', { name: 'Show raw samples (2)' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.getElementById('raw-samples-table')).toBeNull();

    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Hide raw samples (2)' }).getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById('raw-samples-table')).not.toBeNull();
  });

  it('uses persisted threshold incident evidence to preselect the breached metric and falls back cleanly for legacy incidents', async () => {
    const now = Date.now();
    const incidentWithEvidence: IncidentResponse = {
      id: 'inc_ev_11111111111111',
      serviceId: SERVICE_A.id,
      incidentType: 'METRIC_THRESHOLD',
      status: 'open',
      openedAt: now - 5_000,
      resolvedAt: null,
      evidence: {
        initiatingRuleId: 'rul_err',
        initiatingMetric: 'error_rate',
        breachedRules: [
          {
            ruleId: 'rul_err',
            metric: 'error_rate',
            operator: 'gt',
            threshold: 0.05,
            observedAvg: 0.22,
            sampleCount: 3,
            windowMs: 300_000,
          },
          {
            ruleId: 'rul_lat',
            metric: 'latency_ms',
            operator: 'gt',
            threshold: 200,
            observedAvg: 380,
            sampleCount: 3,
            windowMs: 300_000,
          },
        ],
      },
    };
    const legacyIncident: IncidentResponse = {
      id: 'inc_leg_2222222222222',
      serviceId: SERVICE_A.id,
      incidentType: 'METRIC_THRESHOLD',
      status: 'resolved',
      openedAt: now - 60_000,
      resolvedAt: now - 30_000,
    };

    const client = fakeClient({
      listServices: vi.fn(async () => ({ services: [SERVICE_A] })),
      getServiceDetail: vi.fn(async () => DETAIL_A),
      listMeasurements: vi.fn(async () => ({
        measurements: [
          {
            id: 'm1',
            serviceId: SERVICE_A.id,
            metric: 'latency_ms',
            value: 380,
            eventTimestamp: toServerTimestamp(now - 2_000),
            receivedAt: toServerTimestamp(now - 2_000),
          },
          {
            id: 'm2',
            serviceId: SERVICE_A.id,
            metric: 'error_rate',
            value: 0.22,
            eventTimestamp: toServerTimestamp(now - 1_000),
            receivedAt: toServerTimestamp(now - 1_000),
          },
        ],
      })),
      listIncidents: vi.fn(async () => ({ incidents: [incidentWithEvidence, legacyIncident] })),
      getIncident: vi.fn(async (id: string) =>
        id === incidentWithEvidence.id ? incidentWithEvidence : legacyIncident,
      ),
    });

    render(<App client={client} />);
    fireEvent.click(screen.getByRole('button', { name: /Incidents/ }));

    // Open incident with persisted multi-rule evidence
    fireEvent.click(await screen.findByRole('button', { name: incidentWithEvidence.id }));
    const summary = await screen.findByTestId('incident-evidence-summary');
    expect(summary.textContent).toContain('error_rate avg 0.22 > 0.05');
    expect(summary.textContent).toContain('latency_ms avg 380 > 200');

    // Clicking "Inspect service metrics" preselects initiatingMetric (error_rate)
    fireEvent.click(screen.getByRole('button', { name: 'Inspect service metrics' }));
    expect(
      await screen.findByRole('img', { name: /Time-series chart for error_rate/ }),
    ).toBeDefined();

    // Open legacy incident without evidence -> falls back to service telemetry view cleanly
    fireEvent.click(screen.getByRole('button', { name: /Incidents/ }));
    fireEvent.click(await screen.findByRole('button', { name: legacyIncident.id }));
    fireEvent.click(await screen.findByRole('button', { name: 'Inspect service metrics' }));
    expect(await screen.findByLabelText('Service telemetry and charts')).toBeDefined();
  });

  it('renders inclusive threshold operators (>= and <=) accurately on both the chart line and footer', async () => {
    const t0 = Date.parse('2026-10-04T11:50:00.000Z');
    const t1 = Date.parse('2026-10-04T11:55:00.000Z');

    const client = fakeClient({
      listServices: vi.fn(async () => ({ services: [SERVICE_A] })),
      getServiceDetail: vi.fn(async () => DETAIL_A),
      listMetricRules: vi.fn(async () => ({
        rules: [
          {
            id: 'rul_gte',
            serviceId: SERVICE_A.id,
            metric: 'latency_ms',
            operator: 'gte' as const,
            threshold: 200,
            windowMs: 300_000,
            minSamples: 1,
            createdAt: toServerTimestamp(t0),
          },
          {
            id: 'rul_lte',
            serviceId: SERVICE_A.id,
            metric: 'latency_ms',
            operator: 'lte' as const,
            threshold: 50,
            windowMs: 300_000,
            minSamples: 1,
            createdAt: toServerTimestamp(t0),
          },
        ],
      })),
      listMeasurements: vi.fn(async () => ({
        measurements: [
          {
            id: 'm_inc_1',
            serviceId: SERVICE_A.id,
            metric: 'latency_ms',
            value: 120,
            eventTimestamp: toServerTimestamp(t0),
            receivedAt: toServerTimestamp(t0),
          },
          {
            id: 'm_inc_2',
            serviceId: SERVICE_A.id,
            metric: 'latency_ms',
            value: 210,
            eventTimestamp: toServerTimestamp(t1),
            receivedAt: toServerTimestamp(t1),
          },
        ],
      })),
    });

    render(<App client={client} />);

    // Both SVG threshold lines and footer chips use >= and <=
    expect(await screen.findByText('Rule >= 200 ms')).toBeDefined();
    expect(screen.getByText('Rule <= 50 ms')).toBeDefined();
    const footer = screen.getByTestId('chart-thresholds');
    expect(footer.textContent).toContain('Threshold: avg >= 200 ms');
    expect(footer.textContent).toContain('Threshold: avg <= 50 ms');
  });

  it('guides an operator from Overview active issue to incident detail evidence to chart breach and recovery', async () => {
    const t0 = Date.parse('2026-10-04T11:50:00.000Z');
    const tSpike = Date.parse('2026-10-04T11:55:00.000Z');
    const tRecover = Date.parse('2026-10-04T11:58:00.000Z');

    const breachIncident: IncidentResponse = {
      id: 'inc_pay_lat_000000001',
      serviceId: SERVICE_A.id,
      incidentType: 'METRIC_THRESHOLD',
      status: 'open',
      openedAt: tSpike,
      resolvedAt: null,
      evidence: {
        initiatingRuleId: 'rul_pay_lat',
        initiatingMetric: 'latency_ms',
        breachedRules: [
          {
            ruleId: 'rul_pay_lat',
            metric: 'latency_ms',
            operator: 'gt',
            threshold: 200,
            observedAvg: 350,
            sampleCount: 1,
            windowMs: 300_000,
          },
        ],
      },
    };

    const client = fakeClient({
      listServices: vi.fn(async () => ({ services: [SERVICE_A] })),
      getServiceDetail: vi.fn(async () => DETAIL_A),
      listMetricRules: vi.fn(async () => ({
        rules: [
          {
            id: 'rul_pay_lat',
            serviceId: SERVICE_A.id,
            metric: 'latency_ms',
            operator: 'gt' as const,
            threshold: 200,
            windowMs: 300_000,
            minSamples: 1,
            createdAt: toServerTimestamp(t0),
          },
        ],
      })),
      listMeasurements: vi.fn(async () => ({
        measurements: [
          {
            id: 'm_spike',
            serviceId: SERVICE_A.id,
            metric: 'latency_ms',
            value: 350,
            eventTimestamp: toServerTimestamp(tSpike),
            receivedAt: toServerTimestamp(tSpike),
          },
          {
            id: 'm_rec',
            serviceId: SERVICE_A.id,
            metric: 'latency_ms',
            value: 45,
            eventTimestamp: toServerTimestamp(tRecover),
            receivedAt: toServerTimestamp(tRecover),
          },
        ],
      })),
      listIncidents: vi.fn(async () => ({ incidents: [breachIncident] })),
      getIncident: vi.fn(async () => breachIncident),
    });

    render(<App client={client} />);

    // 1. Overview leads with payment-api + triggering metric evidence + Investigate button
    const activePanel = await screen.findByTestId('active-issues-panel');
    expect(activePanel.textContent).toContain('payment-api');
    expect(activePanel.textContent).toContain('latency_ms avg 350 > 200');
    fireEvent.click(screen.getByRole('button', { name: 'Investigate' }));

    // 2. Incident detail leads with headline summary and recorded evidence
    const headline = await screen.findByTestId('incident-headline-summary');
    expect(headline.textContent).toContain('payment-api — Metric threshold breached');
    expect(screen.getByTestId('incident-evidence-summary').textContent).toContain(
      'latency_ms avg 350 > 200',
    );

    // 3. Inspect service metrics navigates to chart, preserves metric in URL, moves focus,
    // and keeps showing "Threshold incident open" even though a normal sample (45) arrived
    // because the recorded incident is still open.
    fireEvent.click(screen.getByRole('button', { name: 'Inspect service metrics' }));
    expect(await screen.findByTestId('chart-rule-status')).toBeDefined();
    expect(screen.getByTestId('chart-rule-status').textContent).toBe('Threshold incident open');
    expect(window.location.search).toContain('metric=latency_ms');
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByLabelText('Service telemetry and charts'));
    });
  });

  it('does not show recovery when a normal sample arrives while the threshold incident is still open, and shows resolved only after the incident closes', async () => {
    const t0 = Date.parse('2026-10-04T11:50:00.000Z');
    const tSpike = Date.parse('2026-10-04T11:55:00.000Z');
    const tNormal = Date.parse('2026-10-04T11:56:00.000Z');
    const tResolved = Date.parse('2026-10-04T11:58:00.000Z');

    let incidentStatus: 'open' | 'resolved' = 'open';
    const makeIncident = (): IncidentResponse => ({
      id: 'inc_avg_window_000001',
      serviceId: SERVICE_A.id,
      incidentType: 'METRIC_THRESHOLD',
      status: incidentStatus,
      openedAt: tSpike,
      resolvedAt: incidentStatus === 'resolved' ? tResolved : null,
      evidence: {
        initiatingRuleId: 'rul_lat',
        initiatingMetric: 'latency_ms',
        breachedRules: [
          {
            ruleId: 'rul_lat',
            metric: 'latency_ms',
            operator: 'gt',
            threshold: 200,
            observedAvg: 225,
            sampleCount: 2,
            windowMs: 300_000,
          },
        ],
      },
    });

    let handlers: RealtimeHandlers | undefined;
    const client = fakeClient({
      listServices: vi.fn(async () => ({ services: [SERVICE_A] })),
      getServiceDetail: vi.fn(async () => DETAIL_A),
      listMetricRules: vi.fn(async () => ({
        rules: [
          {
            id: 'rul_lat',
            serviceId: SERVICE_A.id,
            metric: 'latency_ms',
            operator: 'gt' as const,
            threshold: 200,
            windowMs: 300_000,
            minSamples: 2,
            createdAt: toServerTimestamp(t0),
          },
        ],
      })),
      listMeasurements: vi.fn(async () => ({
        measurements: [
          {
            id: 'm_350',
            serviceId: SERVICE_A.id,
            metric: 'latency_ms',
            value: 350,
            eventTimestamp: toServerTimestamp(tSpike),
            receivedAt: toServerTimestamp(tSpike),
          },
          {
            id: 'm_100',
            serviceId: SERVICE_A.id,
            metric: 'latency_ms',
            value: 100,
            eventTimestamp: toServerTimestamp(tNormal),
            receivedAt: toServerTimestamp(tNormal),
          },
        ],
      })),
      listIncidents: vi.fn(async () => ({ incidents: [makeIncident()] })),
    });

    render(
      <App
        client={client}
        connectRealtime={(h) => {
          handlers = h;
          return { send: vi.fn(), close: vi.fn() };
        }}
      />,
    );

    // Latest raw sample is 100 (< 200), but windowed average is 225 and incident is still open
    const statusPill = await screen.findByTestId('chart-rule-status');
    expect(statusPill.textContent).toBe('Threshold incident open');

    // Once the incident resolves, the chart reflects Incident resolved
    incidentStatus = 'resolved';
    act(() => {
      handlers?.onMessage({
        type: 'incident.resolved',
        serverTime: toServerTimestamp(tResolved),
        incident: makeIncident(),
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('chart-rule-status').textContent).toBe('Incident resolved');
    });
  });

  it('shows setup progression, distinguishes filtered empty telemetry from never-sent telemetry, displays reconnecting banner, and offers Retry on failed requests', async () => {
    let handlers: RealtimeHandlers | undefined;
    let shouldFailMeasurements = true;

    const client = fakeClient({
      listServices: vi.fn(async () => ({ services: [SERVICE_A] })),
      getServiceDetail: vi.fn(async () => ({
        service: SERVICE_A,
        latestHeartbeat: { receivedAt: toServerTimestamp(Date.now()) },
        status: 'healthy' as const,
      })),
      listMeasurements: vi.fn(async (_serviceId, query) => {
        if (shouldFailMeasurements) {
          throw new ApiRequestError('Temporary telemetry outage', {
            code: 'INTERNAL_ERROR',
            status: 500,
          });
        }
        if (query?.metric === 'missing_metric') {
          return { measurements: [] };
        }
        return { measurements: [] };
      }),
    });

    render(
      <App
        client={client}
        connectRealtime={(h) => {
          handlers = h;
          return { send: vi.fn(), close: vi.fn() };
        }}
      />,
    );

    // 1. Failed telemetry request exposes Retry button and recovers when clicked
    expect(await screen.findByText('Temporary telemetry outage')).toBeDefined();
    shouldFailMeasurements = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    // 2. Heartbeat received, waiting for first measurement -> shows step checklist + measurement command + waiting state
    const checklist = await screen.findByTestId('setup-progress');
    expect(checklist.textContent).toContain('✓ First heartbeat received');
    expect(checklist.textContent).toContain('3. Stream first measurement');
    expect(screen.getByTestId('waiting-for-telemetry').textContent).toContain(
      'Waiting for telemetry',
    );
    expect(screen.getByRole('button', { name: 'Copy measurement command' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Copy PowerShell command' })).toBeDefined();
    expect(screen.getByTestId('measurement-cmd-shell').textContent).toContain(
      `curl -X POST`,
    );
    expect(screen.getByTestId('measurement-cmd-powershell').textContent).toContain(
      `Invoke-RestMethod -Method Post`,
    );

    // 3. Filtering to a metric with no results shows distinguishable filtered-empty state with Clear metric filter
    fireEvent.change(screen.getByLabelText('Filter by metric name'), {
      target: { value: 'missing_metric' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    const filteredEmpty = await screen.findByTestId('filtered-empty-measurements');
    expect(filteredEmpty.textContent).toContain('missing_metric');
    fireEvent.click(screen.getByRole('button', { name: 'Clear metric filter' }));
    expect(await screen.findByTestId('waiting-for-telemetry')).toBeDefined();

    // 4. Reconnecting stream status displays clear recovery banner with Refresh now action
    act(() => {
      handlers?.onStatusChange('reconnecting');
    });
    const reconnecting = await screen.findByTestId('stream-reconnecting-banner');
    expect(reconnecting.textContent).toContain('Live stream reconnecting');
    expect(screen.getByRole('button', { name: 'Refresh now' })).toBeDefined();
  });

  it('shows separate heartbeat age and incident state, collapses metadata in Details, and renders a flat incident detail with one copyable ID', async () => {
    const now = Date.now();
    const staleHbTs = toServerTimestamp(now - 180_000);
    const incId = 'inc_flat_detail_check';
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const openIncident = {
      id: incId,
      serviceId: SERVICE_A.id,
      incidentType: 'METRIC_THRESHOLD' as const,
      status: 'open' as const,
      openedAt: now - 60_000,
      resolvedAt: null,
      evidence: {
        initiatingRuleId: 'rule_1',
        initiatingMetric: 'latency_ms',
        breachedRules: [
          {
            ruleId: 'rule_1',
            metric: 'latency_ms',
            operator: 'gt' as const,
            threshold: 200,
            windowMs: 300_000,
            minSamples: 2,
            observedAvg: 260,
            sampleCount: 3,
          },
        ],
      },
    };

    const client = fakeClient({
      listServices: vi.fn(async () => ({ services: [SERVICE_A] })),
      getServiceDetail: vi.fn(async () => ({
        service: SERVICE_A,
        latestHeartbeat: { receivedAt: staleHbTs },
        status: 'stale' as const,
      })),
      listIncidents: vi.fn(async () => ({ incidents: [openIncident] })),
      getIncident: vi.fn(async () => openIncident),
      listMetricRules: vi.fn(async () => ({
        rules: [
          {
            id: 'rule_1',
            serviceId: SERVICE_A.id,
            metric: 'latency_ms',
            operator: 'gt' as const,
            threshold: 200,
            windowMs: 300_000,
            minSamples: 2,
            createdAt: toServerTimestamp(now - 300_000),
          },
        ],
      })),
      listMeasurements: vi.fn(async () => ({
        measurements: [
          {
            id: 'm1',
            serviceId: SERVICE_A.id,
            metric: 'latency_ms',
            value: 350,
            eventTimestamp: toServerTimestamp(now - 30_000),
            receivedAt: toServerTimestamp(now - 30_000),
          },
          {
            id: 'm2',
            serviceId: SERVICE_A.id,
            metric: 'latency_ms',
            value: 140,
            eventTimestamp: toServerTimestamp(now - 5_000),
            receivedAt: toServerTimestamp(now - 5_000),
          },
        ],
      })),
    });

    render(<App client={client} />);

    // 1. Service detail separates heartbeat health (with last age) from incident state
    expect(await screen.findByTestId('service-heartbeat-age')).toBeDefined();
    expect(screen.getByTestId('service-heartbeat-age').textContent).toContain('last 3m ago');
    expect(screen.getByTestId('service-incident-state').textContent).toBe('1 open incident');

    // 2. Service ID and exact timestamps live inside one collapsed Details disclosure
    const details = screen.getByTestId('service-details-disclosure') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.textContent).toContain(SERVICE_A.id);

    // 3. Chart renders with normal latest sample (140 ms) while open incident stays clearly open
    expect(screen.getByTestId('chart-current-reading').textContent).toContain('140 ms');
    expect(screen.getByTestId('chart-rule-status').textContent).toBe('Threshold incident open');

    // 4. Open incident from Overview -> flat incident detail has one copyable incident ID
    fireEvent.click(screen.getByRole('button', { name: 'Investigate' }));
    const idCode = await screen.findByTestId('incident-id-value');
    expect(idCode.textContent).toBe(incId);
    const detailCard = idCode.closest('.incident-detail-card')!;
    // Incident ID appears exactly once in the detail card (no duplicate metadata grid)
    expect(detailCard.textContent?.split(incId).length).toBe(2);

    fireEvent.click(screen.getByRole('button', { name: 'Copy ID' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(incId);
      expect(screen.getByRole('button', { name: 'Copied ID' })).toBeDefined();
    });
  });

  it('distinguishes stale vs active-with-open-incident upstream clues in Dependencies, separates Notifications sections, and removes Incident history filler', async () => {
    const staleUpstream = {
      id: 'svc_stale_db',
      name: 'ledger-db',
      status: 'stale' as const,
      openIncidentCount: 1,
    };
    const activeIncidentUpstream = {
      id: SERVICE_B.id,
      name: SERVICE_B.name,
      status: 'healthy' as const,
      openIncidentCount: 1,
    };
    const client = fakeClient({
      listServices: vi.fn(async () => ({ services: [SERVICE_A, SERVICE_B] })),
      getDependencyGraph: vi.fn(async () => ({
        nodes: [
          { id: SERVICE_A.id, name: SERVICE_A.name, status: 'healthy' as const, openIncidentCount: 0 },
          activeIncidentUpstream,
          staleUpstream,
        ],
        edges: [
          {
            serviceId: SERVICE_A.id,
            dependsOnServiceId: SERVICE_B.id,
            createdAt: toServerTimestamp(Date.now()),
          },
          {
            serviceId: SERVICE_A.id,
            dependsOnServiceId: staleUpstream.id,
            createdAt: toServerTimestamp(Date.now()),
          },
        ],
      })),
      getNotificationConfig: vi.fn(async () => ({
        webhookUrl: 'https://hooks.example.com/alerts',
        enabled: true,
        updatedAt: toServerTimestamp(Date.now()),
      })),
      listNotificationDeliveries: vi.fn(async () => ({ deliveries: [] })),
    });

    render(<App client={client} />);
    await screen.findByRole('button', { name: SERVICE_A.name });

    // 1. Dependencies: direction legend + distinct upstream clues
    fireEvent.click(screen.getByRole('button', { name: 'Dependencies' }));
    expect(await screen.findByTestId('dependency-direction-legend')).toBeDefined();
    fireEvent.click(
      await screen.findByRole('button', {
        name: `Inspect dependency context for ${SERVICE_A.name}`,
      }),
    );
    const selectionCard = await screen.findByLabelText('Selected dependency node');
    expect(selectionCard.textContent).toContain('Upstream clue:');
    expect(selectionCard.textContent).toContain('heartbeat active, 1 open incident');
    expect(selectionCard.textContent).toContain('stale heartbeat, 1 open incident');

    // 2. Notifications: separate configuration, test delivery, and delivery history sections
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
    expect(await screen.findByRole('heading', { name: 'Webhook configuration' })).toBeDefined();
    expect(screen.getByRole('heading', { name: 'Test delivery' })).toBeDefined();
    expect(screen.getByRole('heading', { name: 'Delivery history' })).toBeDefined();

    // 3. Incidents: filler subtitle removed
    fireEvent.click(screen.getByRole('button', { name: /Incidents/ }));
    expect(await screen.findByRole('heading', { name: 'Incident history' })).toBeDefined();
    expect(screen.queryByText(/tracked by the backend/i)).toBeNull();
  });
});
