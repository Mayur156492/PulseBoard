import {
  isApiErrorResponse,
  isHealthReport,
  isIncidentListResponse,
  isIncidentResponse,
  isMeasurementListResponse,
  isServiceDetailResponse,
  isServiceHeartbeatResponse,
  isServiceListResponse,
  isServiceRegistrationResponse,
  type ApiErrorCode,
  type HealthReport,
  type HeartbeatRequest,
  type IncidentListQuery,
  type IncidentListResponse,
  type IncidentResponse,
  type MeasurementListQuery,
  type MeasurementListResponse,
  type ServiceDetailResponse,
  type ServiceHeartbeatResponse,
  type ServiceListResponse,
  type ServiceRegistrationRequest,
  type ServiceRegistrationResponse,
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
}

export interface ApiClient {
  /** Liveness probe. */
  getHealth(signal?: AbortSignal): Promise<HealthReport>;
  /** Readiness probe. */
  getReadiness(signal?: AbortSignal): Promise<HealthReport>;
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

  async function requestJson<T>(
    path: string,
    validate: (body: unknown) => body is T,
    malformedMessage: string,
    requestOptions: {
      readonly method?: 'GET' | 'POST';
      readonly body?: unknown;
      readonly signal?: AbortSignal | undefined;
    } = {},
  ): Promise<T> {
    const method = requestOptions.method ?? 'GET';
    const headers: Record<string, string> = { accept: 'application/json' };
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
