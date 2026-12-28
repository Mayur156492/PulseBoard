import {
  isApiErrorResponse,
  isAuthStatusResponse,
  isChangeMarkerListResponse,
  isChangeMarkerResponse,
  isDependencyGraphResponse,
  isHealthReport,
  isIncidentListResponse,
  isIncidentResponse,
  isMeasurementListResponse,
  isMetricRuleListResponse,
  isMetricRuleResponse,
  isMetricSummaryResponse,
  isNotificationConfigResponse,
  isNotificationDeliveriesResponse,
  isNotificationTestResponse,
  isServiceDependencyEdge,
  isServiceDetailResponse,
  isServiceHeartbeatResponse,
  isServiceImpactResponse,
  isServiceListResponse,
  isServiceMuteResponse,
  isServiceRegistrationResponse,
  isServiceTokenCreatedResponse,
  isServiceTokenListResponse,
  type ApiErrorCode,
  type AuthStatusResponse,
  type ChangeMarkerCreateRequest,
  type ChangeMarkerListResponse,
  type ChangeMarkerResponse,
  type DependencyGraphResponse,
  type HealthReport,
  type HeartbeatRequest,
  type IncidentListQuery,
  type IncidentListResponse,
  type IncidentResponse,
  type MeasurementListQuery,
  type MeasurementListResponse,
  type MetricRuleCreateRequest,
  type MetricRuleListResponse,
  type MetricRuleResponse,
  type MetricSummaryResponse,
  type NotificationConfigResponse,
  type NotificationConfigUpdateRequest,
  type NotificationDeliveriesResponse,
  type NotificationTestResponse,
  type ServiceDependencyEdge,
  type ServiceDetailResponse,
  type ServiceHeartbeatResponse,
  type ServiceImpactResponse,
  type ServiceListResponse,
  type ServiceMuteCreateRequest,
  type ServiceMuteResponse,
  type ServiceRegistrationRequest,
  type ServiceRegistrationResponse,
  type ServiceTokenCreatedResponse,
  type ServiceTokenCreateRequest,
  type ServiceTokenListResponse,
} from '@pulseboard/shared';

/**
 * Why a request failed.
 *
 * `NETWORK_ERROR` means the request never produced a response; the remaining
 * codes come from the API's own error contract.
 */
export type ApiClientErrorCode = ApiErrorCode | 'NETWORK_ERROR' | 'MALFORMED_RESPONSE';

/** Normalized failure from every transport concern, so callers branch on one type. */
export class ApiRequestError extends Error {
  readonly code: ApiClientErrorCode;

  readonly status: number | undefined;

  /** Server-side correlation id, when the API supplied one. */
  readonly requestId: string | undefined;

  constructor(
    message: string,
    options: {
      readonly code: ApiClientErrorCode;
      readonly status?: number;
      readonly requestId?: string;
      readonly cause?: unknown;
    },
  ) {
    super(message, { cause: options.cause });
    this.name = 'ApiRequestError';
    this.code = options.code;
    this.status = options.status;
    this.requestId = options.requestId;
  }
}

export interface ApiClientOptions {
  readonly baseUrl: string;
  /** Injectable for tests; defaults to the platform `fetch`. */
  readonly fetchImpl?: typeof fetch;
  /** Optional in-memory bearer token provider for authenticated deployments. */
  readonly getAuthToken?: () => string | null;
}

export interface ApiClient {
  /** Liveness probe. */
  getHealth(signal?: AbortSignal): Promise<HealthReport>;
  /** Readiness probe. */
  getReadiness(signal?: AbortSignal): Promise<HealthReport>;
  /** Checks whether API authentication is enabled and whether the current token is valid. */
  getAuthStatus(signal?: AbortSignal): Promise<AuthStatusResponse>;
  /** Lists scoped ingestion token metadata for a service. */
  listServiceTokens(serviceId: string, signal?: AbortSignal): Promise<ServiceTokenListResponse>;
  /** Creates a new scoped ingestion token for a service. */
  createServiceToken(
    serviceId: string,
    payload: ServiceTokenCreateRequest,
    signal?: AbortSignal,
  ): Promise<ServiceTokenCreatedResponse>;
  /** Revokes an active service ingestion token. */
  revokeServiceToken(serviceId: string, tokenId: string, signal?: AbortSignal): Promise<void>;
  /** Lists all registered services. */
  listServices(signal?: AbortSignal): Promise<ServiceListResponse>;
  /** Registers a new service. */
  createService(
    payload: ServiceRegistrationRequest,
    signal?: AbortSignal,
  ): Promise<ServiceRegistrationResponse>;
  /** Fetches detail and latest heartbeat status for one service. */
  getServiceDetail(serviceId: string, signal?: AbortSignal): Promise<ServiceDetailResponse>;
  /** Sends a heartbeat for a registered service. */
  sendHeartbeat(
    serviceId: string,
    payload?: HeartbeatRequest,
    signal?: AbortSignal,
  ): Promise<ServiceHeartbeatResponse>;
  /** Lists telemetry measurements for a service with cursor pagination. */
  listMeasurements(
    serviceId: string,
    query?: MeasurementListQuery,
    signal?: AbortSignal,
  ): Promise<MeasurementListResponse>;
  /** Lists incidents globally or filtered by service/status with cursor pagination. */
  listIncidents(query?: IncidentListQuery, signal?: AbortSignal): Promise<IncidentListResponse>;
  /** Fetches a single incident by ID. */
  getIncident(incidentId: string, signal?: AbortSignal): Promise<IncidentResponse>;
  /** Fetches windowed metric rollups for a service. */
  getMetricSummary(
    serviceId: string,
    query?: { readonly windowMs?: number; readonly metric?: string },
    signal?: AbortSignal,
  ): Promise<MetricSummaryResponse>;
  /** Lists deterministic metric threshold rules for a service. */
  listMetricRules(serviceId: string, signal?: AbortSignal): Promise<MetricRuleListResponse>;
  /** Creates or updates a metric threshold rule for a service. */
  createMetricRule(
    serviceId: string,
    payload: MetricRuleCreateRequest,
    signal?: AbortSignal,
  ): Promise<MetricRuleResponse>;
  /** Deletes a metric threshold rule. */
  deleteMetricRule(serviceId: string, ruleId: string, signal?: AbortSignal): Promise<void>;
  /** Fetches the full service dependency topology graph. */
  getDependencyGraph(signal?: AbortSignal): Promise<DependencyGraphResponse>;
  /** Fetches upstream dependencies, downstream blast radius, and affected upstream services. */
  getServiceImpact(serviceId: string, signal?: AbortSignal): Promise<ServiceImpactResponse>;
  /** Adds a directed dependency edge (serviceId depends on dependsOnServiceId). */
  addServiceDependency(
    serviceId: string,
    dependsOnServiceId: string,
    signal?: AbortSignal,
  ): Promise<ServiceDependencyEdge>;
  /** Removes a directed dependency edge. */
  removeServiceDependency(
    serviceId: string,
    dependsOnServiceId: string,
    signal?: AbortSignal,
  ): Promise<void>;
  /** Reads the webhook notification configuration. */
  getNotificationConfig(signal?: AbortSignal): Promise<NotificationConfigResponse>;
  /** Updates the webhook notification configuration. */
  updateNotificationConfig(
    payload: NotificationConfigUpdateRequest,
    signal?: AbortSignal,
  ): Promise<NotificationConfigResponse>;
  /** Sends a test webhook notification and records the delivery outcome. */
  sendTestNotification(signal?: AbortSignal): Promise<NotificationTestResponse>;
  /** Lists recent webhook notification delivery attempts. */
  listNotificationDeliveries(
    query?: { readonly limit?: number },
    signal?: AbortSignal,
  ): Promise<NotificationDeliveriesResponse>;
  /** Gets the active maintenance mute for a service, if any. */
  getServiceMute(serviceId: string, signal?: AbortSignal): Promise<ServiceMuteResponse>;
  /** Mutes notifications for a service until a future timestamp. */
  createServiceMute(
    serviceId: string,
    payload: ServiceMuteCreateRequest,
    signal?: AbortSignal,
  ): Promise<ServiceMuteResponse>;
  /** Ends an active maintenance mute early. */
  endServiceMute(serviceId: string, signal?: AbortSignal): Promise<ServiceMuteResponse>;
  /** Lists deployment and configuration change markers for a service. */
  listChangeMarkers(
    serviceId: string,
    query?: { readonly from?: number; readonly to?: number; readonly limit?: number },
    signal?: AbortSignal,
  ): Promise<ChangeMarkerListResponse>;
  /** Records a deployment or configuration change marker for a service. */
  createChangeMarker(
    serviceId: string,
    payload: ChangeMarkerCreateRequest,
    signal?: AbortSignal,
  ): Promise<ChangeMarkerResponse>;
}

/**
 * Detects an aborted request without depending on `DOMException`.
 *
 * `instanceof DOMException` is unreliable across realms (a jsdom test realm, or
 * a polyfill), so the abort is identified by its stable `name`.
 */
function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, '')}${path}`;
}

function buildQueryString(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      search.set(key, String(value));
    }
  }
  const encoded = search.toString();
  return encoded.length > 0 ? `?${encoded}` : '';
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch (error) {
    throw new ApiRequestError('The API returned a response that was not JSON', {
      code: 'MALFORMED_RESPONSE',
      status: response.status,
      cause: error,
    });
  }
}

/**
 * Creates the web app's only door to the API.
 *
 * All persistence lives behind the backend (pulseboard-architecture rule 1), so
 * this client is the complete network surface of the UI. Every response is
 * validated before it is handed to the UI layer.
 */
export function createApiClient(options: ApiClientOptions): ApiClient {
  const { baseUrl } = options;
  const doFetch = options.fetchImpl ?? globalThis.fetch;

  if (typeof doFetch !== 'function') {
    throw new TypeError('No fetch implementation is available');
  }

  function buildAuthHeaders(base: Record<string, string>): Record<string, string> {
    const token = options.getAuthToken?.();
    if (token !== null && token !== undefined && token.length > 0) {
      return { ...base, authorization: `Bearer ${token}` };
    }
    return base;
  }

  async function requestJson<T>(
    path: string,
    validate: (body: unknown) => body is T,
    malformedMessage: string,
    requestOptions: {
      readonly method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
      readonly body?: unknown;
      readonly signal?: AbortSignal | undefined;
    } = {},
  ): Promise<T> {
    const method = requestOptions.method ?? 'GET';
    const headers: Record<string, string> = buildAuthHeaders({ accept: 'application/json' });
    const init: RequestInit = {
      method,
      headers,
      // `null` rather than `undefined`: with exactOptionalPropertyTypes an
      // explicit `undefined` is not a valid AbortSignal.
      signal: requestOptions.signal ?? null,
    };

    if (requestOptions.body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(requestOptions.body);
    }

    let response: Response;
    try {
      response = await doFetch(joinUrl(baseUrl, path), init);
    } catch (error) {
      // Aborts are a normal control-flow signal, not a failure to report.
      if (isAbortError(error)) throw error;

      throw new ApiRequestError('Could not reach the PulseBoard API', {
        code: 'NETWORK_ERROR',
        cause: error,
      });
    }

    if (!response.ok) {
      const body = await readJson(response).catch(() => undefined);

      if (isApiErrorResponse(body)) {
        throw new ApiRequestError(body.error.message, {
          code: body.error.code,
          status: response.status,
          requestId: body.error.requestId,
        });
      }

      throw new ApiRequestError(`The API responded with status ${String(response.status)}`, {
        code: 'MALFORMED_RESPONSE',
        status: response.status,
      });
    }

    const body = await readJson(response);
    if (!validate(body)) {
      throw new ApiRequestError(malformedMessage, {
        code: 'MALFORMED_RESPONSE',
        status: response.status,
      });
    }

    return body;
  }

  return {
    getHealth: (signal) =>
      requestJson('/health', isHealthReport, 'The API returned an unexpected health payload', {
        signal,
      }),
    getReadiness: (signal) =>
      requestJson('/ready', isHealthReport, 'The API returned an unexpected health payload', {
        signal,
      }),
    getAuthStatus: (signal) =>
      requestJson(
        '/auth/status',
        isAuthStatusResponse,
        'The API returned an unexpected auth status payload',
        { signal },
      ),
    listServiceTokens: (serviceId, signal) =>
      requestJson(
        `/services/${encodeURIComponent(serviceId)}/tokens`,
        isServiceTokenListResponse,
        'The API returned an unexpected service tokens payload',
        { signal },
      ),
    createServiceToken: (serviceId, payload, signal) =>
      requestJson(
        `/services/${encodeURIComponent(serviceId)}/tokens`,
        isServiceTokenCreatedResponse,
        'The API returned an unexpected service token payload',
        { method: 'POST', body: payload, signal },
      ),
    revokeServiceToken: async (serviceId, tokenId, signal) => {
      let response: Response;
      try {
        response = await doFetch(
          joinUrl(
            baseUrl,
            `/services/${encodeURIComponent(serviceId)}/tokens/${encodeURIComponent(tokenId)}`,
          ),
          {
            method: 'DELETE',
            headers: buildAuthHeaders({ accept: 'application/json' }),
            signal: signal ?? null,
          },
        );
      } catch (error) {
        if (isAbortError(error)) throw error;
        throw new ApiRequestError('Could not reach the PulseBoard API', {
          code: 'NETWORK_ERROR',
          cause: error,
        });
      }
      if (!response.ok) {
        const body = await readJson(response).catch(() => undefined);
        if (isApiErrorResponse(body)) {
          throw new ApiRequestError(body.error.message, {
            code: body.error.code,
            status: response.status,
            requestId: body.error.requestId,
          });
        }
        throw new ApiRequestError(`The API responded with status ${String(response.status)}`, {
          code: 'MALFORMED_RESPONSE',
          status: response.status,
        });
      }
    },
    listServices: (signal) =>
      requestJson(
        '/services',
        isServiceListResponse,
        'The API returned an unexpected services payload',
        { signal },
      ),
    createService: (payload, signal) =>
      requestJson(
        '/services',
        isServiceRegistrationResponse,
        'The API returned an unexpected service registration payload',
        { method: 'POST', body: payload, signal },
      ),
    getServiceDetail: (serviceId, signal) =>
      requestJson(
        `/services/${encodeURIComponent(serviceId)}`,
        isServiceDetailResponse,
        'The API returned an unexpected service detail payload',
        { signal },
      ),
    sendHeartbeat: (serviceId, payload = {}, signal) =>
      requestJson(
        `/services/${encodeURIComponent(serviceId)}/heartbeats`,
        isServiceHeartbeatResponse,
        'The API returned an unexpected heartbeat payload',
        { method: 'POST', body: payload, signal },
      ),
    listMeasurements: (serviceId, query = {}, signal) => {
      const qs = buildQueryString({
        metric: query.metric,
        from: query.from,
        to: query.to,
        limit: query.limit,
        cursor: query.cursor,
      });
      return requestJson(
        `/services/${encodeURIComponent(serviceId)}/measurements${qs}`,
        isMeasurementListResponse,
        'The API returned an unexpected measurements payload',
        { signal },
      );
    },
    listIncidents: (query = {}, signal) => {
      const qs = buildQueryString({
        serviceId: query.serviceId,
        status: query.status,
        limit: query.limit,
        cursor: query.cursor,
      });
      return requestJson(
        `/incidents${qs}`,
        isIncidentListResponse,
        'The API returned an unexpected incidents payload',
        { signal },
      );
    },
    getIncident: (incidentId, signal) =>
      requestJson(
        `/incidents/${encodeURIComponent(incidentId)}`,
        isIncidentResponse,
        'The API returned an unexpected incident payload',
        { signal },
      ),
    getMetricSummary: (serviceId, query = {}, signal) => {
      const qs = buildQueryString({
        windowMs: query.windowMs,
        metric: query.metric,
      });
      return requestJson(
        `/services/${encodeURIComponent(serviceId)}/metrics/summary${qs}`,
        isMetricSummaryResponse,
        'The API returned an unexpected metric summary payload',
        { signal },
      );
    },
    listMetricRules: (serviceId, signal) =>
      requestJson(
        `/services/${encodeURIComponent(serviceId)}/rules`,
        isMetricRuleListResponse,
        'The API returned an unexpected metric rules payload',
        { signal },
      ),
    createMetricRule: (serviceId, payload, signal) =>
      requestJson(
        `/services/${encodeURIComponent(serviceId)}/rules`,
        isMetricRuleResponse,
        'The API returned an unexpected metric rule payload',
        { method: 'POST', body: payload, signal },
      ),
    deleteMetricRule: async (serviceId, ruleId, signal) => {
      let response: Response;
      try {
        response = await doFetch(
          joinUrl(
            baseUrl,
            `/services/${encodeURIComponent(serviceId)}/rules/${encodeURIComponent(ruleId)}`,
          ),
          {
            method: 'DELETE',
            headers: buildAuthHeaders({ accept: 'application/json' }),
            signal: signal ?? null,
          },
        );
      } catch (error) {
        if (isAbortError(error)) throw error;
        throw new ApiRequestError('Could not reach the PulseBoard API', {
          code: 'NETWORK_ERROR',
          cause: error,
        });
      }
      if (!response.ok) {
        const body = await readJson(response).catch(() => undefined);
        if (isApiErrorResponse(body)) {
          throw new ApiRequestError(body.error.message, {
            code: body.error.code,
            status: response.status,
            requestId: body.error.requestId,
          });
        }
        throw new ApiRequestError(`The API responded with status ${String(response.status)}`, {
          code: 'MALFORMED_RESPONSE',
          status: response.status,
        });
      }
    },
    getDependencyGraph: (signal) =>
      requestJson(
        '/dependencies/graph',
        isDependencyGraphResponse,
        'The API returned an unexpected dependency graph payload',
        { signal },
      ),
    getServiceImpact: (serviceId, signal) =>
      requestJson(
        `/services/${encodeURIComponent(serviceId)}/impact`,
        isServiceImpactResponse,
        'The API returned an unexpected service impact payload',
        { signal },
      ),
    addServiceDependency: (serviceId, dependsOnServiceId, signal) =>
      requestJson(
        `/services/${encodeURIComponent(serviceId)}/dependencies`,
        isServiceDependencyEdge,
        'The API returned an unexpected dependency edge payload',
        { method: 'POST', body: { dependsOnServiceId }, signal },
      ),
    removeServiceDependency: async (serviceId, dependsOnServiceId, signal) => {
      let response: Response;
      try {
        response = await doFetch(
          joinUrl(
            baseUrl,
            `/services/${encodeURIComponent(serviceId)}/dependencies/${encodeURIComponent(dependsOnServiceId)}`,
          ),
          {
            method: 'DELETE',
            headers: buildAuthHeaders({ accept: 'application/json' }),
            signal: signal ?? null,
          },
        );
      } catch (error) {
        if (isAbortError(error)) throw error;
        throw new ApiRequestError('Could not reach the PulseBoard API', {
          code: 'NETWORK_ERROR',
          cause: error,
        });
      }
      if (!response.ok) {
        const body = await readJson(response).catch(() => undefined);
        if (isApiErrorResponse(body)) {
          throw new ApiRequestError(body.error.message, {
            code: body.error.code,
            status: response.status,
            requestId: body.error.requestId,
          });
        }
        throw new ApiRequestError(`The API responded with status ${String(response.status)}`, {
          code: 'MALFORMED_RESPONSE',
          status: response.status,
        });
      }
    },
    getNotificationConfig: (signal) =>
      requestJson(
        '/notifications/config',
        isNotificationConfigResponse,
        'The API returned an unexpected notification config payload',
        { signal },
      ),
    updateNotificationConfig: (payload, signal) =>
      requestJson(
        '/notifications/config',
        isNotificationConfigResponse,
        'The API returned an unexpected notification config payload',
        { method: 'PUT', body: payload, signal },
      ),
    sendTestNotification: (signal) =>
      requestJson(
        '/notifications/test',
        isNotificationTestResponse,
        'The API returned an unexpected test notification payload',
        { method: 'POST', body: {}, signal },
      ),
    listNotificationDeliveries: (query = {}, signal) => {
      const qs = buildQueryString({ limit: query.limit });
      return requestJson(
        `/notifications/deliveries${qs}`,
        isNotificationDeliveriesResponse,
        'The API returned an unexpected notification deliveries payload',
        { signal },
      );
    },
    getServiceMute: (serviceId, signal) =>
      requestJson(
        `/services/${encodeURIComponent(serviceId)}/mute`,
        isServiceMuteResponse,
        'The API returned an unexpected service mute payload',
        { signal },
      ),
    createServiceMute: (serviceId, payload, signal) =>
      requestJson(
        `/services/${encodeURIComponent(serviceId)}/mute`,
        isServiceMuteResponse,
        'The API returned an unexpected service mute payload',
        { method: 'POST', body: payload, signal },
      ),
    endServiceMute: (serviceId, signal) =>
      requestJson(
        `/services/${encodeURIComponent(serviceId)}/mute`,
        isServiceMuteResponse,
        'The API returned an unexpected service mute payload',
        { method: 'DELETE', signal },
      ),
    listChangeMarkers: (serviceId, query = {}, signal) => {
      const qs = buildQueryString({
        from: query.from,
        to: query.to,
        limit: query.limit,
      });
      return requestJson(
        `/services/${encodeURIComponent(serviceId)}/markers${qs}`,
        isChangeMarkerListResponse,
        'The API returned an unexpected change markers payload',
        { signal },
      );
    },
    createChangeMarker: (serviceId, payload, signal) =>
      requestJson(
        `/services/${encodeURIComponent(serviceId)}/markers`,
        isChangeMarkerResponse,
        'The API returned an unexpected change marker payload',
        { method: 'POST', body: payload, signal },
      ),
  };
}

/** Turns any thrown value into a message safe to render. */
export function describeApiError(error: unknown): string {
  if (error instanceof ApiRequestError) {
    return error.requestId === undefined
      ? error.message
      : `${error.message} (request ${error.requestId})`;
  }

  return 'An unexpected error occurred';
}
