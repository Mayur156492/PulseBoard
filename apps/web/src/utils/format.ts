import {
  formatServerTimestamp,
  toServerTimestamp,
  type ServiceStatus,
} from '@pulseboard/shared';

/** Formats a millisecond timestamp as a concise readable local date/time string. */
export function formatLocalDateTime(timestampMs: number): string {
  return new Date(timestampMs).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/** Formats a millisecond timestamp as exact ISO-8601 UTC for tooltips/disclosures. */
export function formatExactUtc(timestampMs: number): string {
  return formatServerTimestamp(toServerTimestamp(timestampMs));
}

/**
 * Distinguishes a stale upstream heartbeat from an upstream service that is
 * reporting heartbeats while carrying open incidents.
 */
export function describeUpstreamClue(
  status: ServiceStatus,
  openIncidentCount: number,
): string {
  const incidentPhrase =
    openIncidentCount === 1
      ? '1 open incident'
      : `${String(openIncidentCount)} open incidents`;

  if (status === 'stale' && openIncidentCount > 0) {
    return `stale heartbeat, ${incidentPhrase}`;
  }
  if (status === 'stale') {
    return 'stale heartbeat';
  }
  if (openIncidentCount > 0) {
    return status === 'healthy'
      ? `heartbeat active, ${incidentPhrase}`
      : `awaiting heartbeat, ${incidentPhrase}`;
  }
  if (status === 'healthy') {
    return 'heartbeat active';
  }
  return 'awaiting heartbeat';
}
