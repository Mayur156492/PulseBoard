/**
 * Public surface of `@pulseboard/shared`.
 *
 * This package holds wire contracts only. It must never import from the API or
 * the web app, must never perform I/O, and must never contain database or
 * business logic (pulseboard-architecture rule 1: the UI never accesses the
 * database directly, and the shared package is part of the UI's dependency
 * surface).
 */export {
  isHealthReport,
  type HealthCheckReport,
  type HealthReport,
  type HealthStatus,
} from './health.js';
export {
  API_ERROR_CODES,
  isApiErrorResponse,
  type ApiErrorCode,
  type ApiErrorResponse,
  type FieldError,
} from './api-errors.js';
export {
  formatServerTimestamp,
  toServerTimestamp,
  type ServerTimestamp,
} from './time.js';
export {
  isServiceStatus,
  isServiceRegistrationResponse,
  isServiceListResponse,
  isServiceHeartbeatResponse,
  isServiceDetailResponse,
  type ServiceRegistrationRequest,
  type ServiceRegistrationResponse,
  type ServiceListResponse,
  type HeartbeatRequest,
  type ServiceHeartbeatResponse,
  type ServiceStatus,
  type ServiceDetailResponse,
} from './service-contracts.js';
export {
  isMeasurementResponse,
  isMeasurementListResponse,
  type MeasurementCreateRequest,
  type MeasurementResponse,
  type MeasurementListQuery,
  type MeasurementListResponse,
  type MeasurementCursor,
} from './measurement-contracts.js';
export {
  isBreachedRuleEvidence,
  isIncidentEvidence,
  isIncidentResponse,
  isIncidentListResponse,
  isResolvedIncident,
  type BreachedRuleEvidence,
  type IncidentEvidence,
  type IncidentResponse,
  type ResolvedIncidentResponse,
  type IncidentListQuery,
  type IncidentListResponse,
  type IncidentCursor,
  type IncidentStatus,
  type IncidentType,
} from './incident-contracts.js';
export {
  isValidIncidentId,
  INCIDENT_ID_PATTERN,
  INCIDENT_ID_PATTERN_SOURCE,
} from './incident-id.js';
export {
  isServerRealtimeMessage,
  isClientRealtimeMessage,
  parseServerRealtimeMessage,
  parseClientRealtimeMessage,
  type RealtimeErrorCode,
  type ServerRealtimeMessage,
  type RealtimeDomainEvent,
  type ClientRealtimeMessage,
} from './realtime-contracts.js';
export {
  isMetricRuleOperator,
  isMetricAggregate,
  isMetricSummaryResponse,
  isMetricRuleResponse,
  isMetricRuleListResponse,
  type MetricRuleOperator,
  type MetricAggregate,
  type MetricSummaryResponse,
  type MetricRuleCreateRequest,
  type MetricRuleResponse,
  type MetricRuleListResponse,
} from './metric-contracts.js';
export {
  isServiceDependencyEdge,
  isDependencyGraphNode,
  isDependencyGraphResponse,
  isServiceImpactResponse,
  type ServiceDependencyCreateRequest,
  type ServiceDependencyEdge,
  type DependencyGraphNode,
  type DependencyGraphResponse,
  type ServiceImpactResponse,
} from './dependency-contracts.js';
export {
  isAuthStatusResponse,
  isServiceTokenSummary,
  isServiceTokenCreatedResponse,
  isServiceTokenListResponse,
  type AuthRole,
  type AuthStatusResponse,
  type ServiceTokenCreateRequest,
  type ServiceTokenSummary,
  type ServiceTokenCreatedResponse,
  type ServiceTokenListResponse,
} from './auth-contracts.js';
export {
  isNotificationConfigResponse,
  isNotificationDeliveryRecord,
  isNotificationDeliveriesResponse,
  isNotificationTestResponse,
  type NotificationEventType,
  type NotificationDeliveryStatus,
  type NotificationConfigUpdateRequest,
  type NotificationConfigResponse,
  type NotificationDeliveryRecord,
  type NotificationDeliveriesResponse,
  type NotificationTestResponse,
} from './notification-contracts.js';
export {
  isServiceMuteRecord,
  isServiceMuteResponse,
  type ServiceMuteCreateRequest,
  type ServiceMuteRecord,
  type ServiceMuteResponse,
} from './mute-contracts.js';
export {
  isChangeMarkerListResponse,
  isChangeMarkerResponse,
  type ChangeMarkerCreateRequest,
  type ChangeMarkerKind,
  type ChangeMarkerListResponse,
  type ChangeMarkerResponse,
} from './marker-contracts.js';