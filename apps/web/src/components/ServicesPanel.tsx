import type { ServiceRegistrationResponse, ServiceStatus } from '@pulseboard/shared';
import { useEffect, useRef, useState, type FormEvent } from 'react';

import { describeApiError, type ApiClient } from '../api/client.js';
import { formatSampleAge } from './MetricChart.js';
import { StatusBadge } from './StatusBadge.js';

export type ServicesLoadState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly services: readonly ServiceRegistrationResponse[] }
  | { readonly kind: 'error'; readonly message: string };

export interface ServicesPanelProps {
  readonly client: ApiClient;
  readonly state: ServicesLoadState;
  readonly selectedServiceId: string | null;
  readonly statusByServiceId: Readonly<Record<string, ServiceStatus>>;
  readonly lastHeartbeatAtByServiceId?: Readonly<Record<string, number | null>>;
  readonly openIncidentCountByServiceId: Readonly<Record<string, number>>;
  readonly focusServiceId?: string | null;
  readonly onFocusServiceHandled?: () => void;
  readonly onSelectService: (serviceId: string) => void;
  readonly onServiceCreated: (service: ServiceRegistrationResponse) => void;
  readonly onRetry?: () => void;
}

export function ServicesPanel({
  client,
  state,
  selectedServiceId,
  statusByServiceId,
  lastHeartbeatAtByServiceId = {},
  openIncidentCountByServiceId,
  focusServiceId = null,
  onFocusServiceHandled,
  onSelectService,
  onServiceCreated,
  onRetry,
}: ServicesPanelProps) {
  const [formOpen, setFormOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const rowButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => {
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (focusServiceId === null) return;
    const btn = rowButtonRefs.current[focusServiceId];
    if (btn !== null && btn !== undefined) {
      btn.focus();
      onFocusServiceHandled?.();
    }
  }, [focusServiceId, onFocusServiceHandled]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (trimmedName.length === 0) {
      setFormError('Enter a service name.');
      return;
    }

    setSubmitting(true);
    setFormError(null);
    try {
      const trimmedDescription = description.trim();
      const created = await client.createService(
        trimmedDescription.length > 0
          ? { name: trimmedName, description: trimmedDescription }
          : { name: trimmedName },
      );
      setName('');
      setDescription('');
      setFormOpen(false);
      onServiceCreated(created);
    } catch (error) {
      setFormError(describeApiError(error));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="panel services-panel" aria-labelledby="services-heading">
      <div className="panel-header">
        <div>
          <h2 id="services-heading">Services</h2>
          {state.kind === 'ready' && (
            <p className="panel-subtitle">
              {state.services.length === 1
                ? '1 registered service'
                : `${String(state.services.length)} registered services`}
            </p>
          )}
        </div>
        <button
          type="button"
          className="btn btn-primary"
          aria-expanded={formOpen}
          onClick={() => {
            setFormOpen((open) => !open);
            setFormError(null);
          }}
        >
          {formOpen ? 'Cancel' : 'Register service'}
        </button>
      </div>

      {formOpen && (
        <form className="register-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
          <div className="form-field">
            <label htmlFor="service-name-input">Service name</label>
            <input
              id="service-name-input"
              name="name"
              type="text"
              required
              maxLength={256}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. payment-api"
              aria-invalid={formError !== null && name.trim().length === 0}
            />
          </div>
          <div className="form-field">
            <label htmlFor="service-description-input">Description (optional)</label>
            <input
              id="service-description-input"
              name="description"
              type="text"
              maxLength={1024}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Handles checkout and card authorization"
            />
          </div>
          {formError !== null && (
            <p role="alert" className="form-error">
              {formError}
            </p>
          )}
          <div className="form-actions">
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? 'Registering…' : 'Create service'}
            </button>
          </div>
        </form>
      )}

      {state.kind === 'loading' && <p className="state-message">Loading services…</p>}

      {state.kind === 'error' && (
        <div role="alert" className="error-recovery-box">
          <p className="state-message">{state.message}</p>
          {onRetry !== undefined && (
            <button type="button" className="btn btn-secondary btn-compact" onClick={onRetry}>
              Retry
            </button>
          )}
        </div>
      )}

      {state.kind === 'ready' && state.services.length === 0 && (
        <div className="empty-state">
          <p>No services registered yet.</p>
          <p className="empty-state-hint">
            Register a service to start collecting heartbeats, telemetry, and stale-service
            incidents.
          </p>
          {!formOpen && (
            <button
              type="button"
              className="btn btn-primary btn-compact"
              style={{ marginTop: '0.65rem' }}
              onClick={() => {
                setFormOpen(true);
                setFormError(null);
              }}
            >
              Register your first service
            </button>
          )}
        </div>
      )}

      {state.kind === 'ready' && state.services.length > 0 && (() => {
        const needle = searchQuery.trim().toLowerCase();
        const filteredServices =
          needle.length === 0
            ? state.services
            : state.services.filter(
                (s) =>
                  s.name.toLowerCase().includes(needle) ||
                  s.id.toLowerCase().includes(needle) ||
                  (s.description?.toLowerCase().includes(needle) ?? false),
              );

        return (
          <>
            {state.services.length > 1 && (
              <div className="service-search-wrap">
                <label htmlFor="service-search-input" className="sr-only">
                  Filter services
                </label>
                <input
                  id="service-search-input"
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter services by name or ID…"
                />
              </div>
            )}

            {filteredServices.length === 0 ? (
              <div className="empty-inline-box">
                <p className="empty-inline">No services match &ldquo;{searchQuery}&rdquo;.</p>
                <button
                  type="button"
                  className="btn btn-secondary btn-compact"
                  onClick={() => setSearchQuery('')}
                >
                  Clear search
                </button>
              </div>
            ) : (
              <ul className="service-list">
                {filteredServices.map((service) => {
                  const isSelected = service.id === selectedServiceId;
                  const knownStatus = statusByServiceId[service.id];
                  const openIncidents = openIncidentCountByServiceId[service.id] ?? 0;
                  const lastHeartbeatAt = lastHeartbeatAtByServiceId[service.id] ?? null;
                  const heartbeatLabel =
                    lastHeartbeatAt !== null
                      ? `Heartbeat ${formatSampleAge(lastHeartbeatAt, nowMs)}`
                      : 'No heartbeat yet';
                  const rowTone =
                    openIncidents > 0
                      ? 'danger'
                      : knownStatus === 'stale'
                        ? 'warn'
                        : knownStatus === 'healthy'
                          ? 'ok'
                          : 'neutral';

                  return (
                    <li key={service.id} className="service-list-item">
                      <button
                        ref={(el) => {
                          rowButtonRefs.current[service.id] = el;
                        }}
                        type="button"
                        className="service-row-btn"
                        data-tone={rowTone}
                        aria-current={isSelected ? 'true' : undefined}
                        onClick={() => onSelectService(service.id)}
                      >
                        <div className="service-row-top">
                          <span className="service-name">{service.name}</span>
                          {knownStatus !== undefined && <StatusBadge status={knownStatus} />}
                        </div>
                        <div className="service-row-meta">
                          <span className="tabular">{heartbeatLabel}</span>
                          {openIncidents > 0 ? (
                            <span className="incident-pill">
                              {openIncidents === 1
                                ? '1 open incident'
                                : `${String(openIncidents)} open incidents`}
                            </span>
                          ) : (
                            <span>0 open incidents</span>
                          )}
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        );
      })()}
    </section>
  );
}
