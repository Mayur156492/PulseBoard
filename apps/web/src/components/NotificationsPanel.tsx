import type {
  NotificationDeliveryRecord,
  NotificationEventType,
} from '@pulseboard/shared';
import { useCallback, useEffect, useState, type FormEvent } from 'react';

import { describeApiError, type ApiClient } from '../api/client.js';

export interface NotificationsPanelProps {
  readonly client: ApiClient;
  readonly refreshToken: number;
  readonly serviceNameById: Record<string, string>;
}

const EVENT_LABELS: Record<NotificationEventType, string> = {
  'incident.opened': 'Incident opened',
  'incident.resolved': 'Incident resolved',
  test: 'Test notification',
};

function formatAttemptTime(ms: number): string {
  return new Date(ms).toLocaleString();
}

export function NotificationsPanel({
  client,
  refreshToken,
  serviceNameById,
}: NotificationsPanelProps) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [deliveries, setDeliveries] = useState<readonly NotificationDeliveryRecord[]>([]);

  const loadData = useCallback(
    async (signal?: AbortSignal): Promise<void> => {
      setLoading(true);
      setLoadError(null);
      try {
        const [config, history] = await Promise.all([
          client.getNotificationConfig(signal),
          client.listNotificationDeliveries({ limit: 50 }, signal),
        ]);
        if (signal?.aborted) return;
        setWebhookUrl(config.webhookUrl ?? '');
        setEnabled(config.enabled);
        setDeliveries(history.deliveries);
      } catch (error) {
        if (signal?.aborted) return;
        setLoadError(describeApiError(error));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [client],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadData(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadData, refreshToken]);

  const handleSave = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setSaving(true);
    setActionError(null);
    setActionSuccess(null);
    const trimmed = webhookUrl.trim();
    try {
      const updated = await client.updateNotificationConfig({
        webhookUrl: trimmed,
        enabled,
      });
      setWebhookUrl(updated.webhookUrl);
      setEnabled(updated.enabled);
      setActionSuccess('Notification settings saved.');
    } catch (error) {
      setActionError(describeApiError(error));
    } finally {
      setSaving(false);
    }
  };

  const handleSendTest = async (): Promise<void> => {
    setTesting(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const result = await client.sendTestNotification();
      const { delivery } = result;
      setDeliveries((prev) => [delivery, ...prev].slice(0, 50));
      if (delivery.status === 'delivered') {
        setActionSuccess(
          `Test notification delivered (HTTP ${String(delivery.httpStatus ?? 200)}).`,
        );
      } else {
        setActionError(
          `Test notification failed: ${delivery.errorMessage ?? `HTTP ${String(delivery.httpStatus ?? 'error')}`}`,
        );
      }
    } catch (error) {
      setActionError(describeApiError(error));
    } finally {
      setTesting(false);
    }
  };

  return (
    <section className="panel" aria-labelledby="notifications-heading" data-testid="notifications-panel">
      <div className="panel-header">
        <div>
          <h2 id="notifications-heading">Incident notifications</h2>
          <p className="panel-subtitle">
            Deliver incident opening and recovery alerts to a webhook endpoint. Delivery failures
            are recorded below without interrupting incident tracking.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => void loadData()}
          disabled={loading}
        >
          Refresh log
        </button>
      </div>

      {loading && deliveries.length === 0 ? (
        <p className="empty-state">Loading notification settings…</p>
      ) : loadError !== null ? (
        <p role="alert" className="form-error">
          {loadError}
        </p>
      ) : (
        <>
          <form className="register-form" onSubmit={(e) => void handleSave(e)} noValidate>
            <div className="form-field">
              <label htmlFor="webhook-url-input">Webhook URL</label>
              <input
                id="webhook-url-input"
                type="url"
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder="https://hooks.example.com/pulseboard"
                autoComplete="off"
              />
            </div>
            <div className="form-field">
              <label className="checkbox-label" htmlFor="notifications-enabled-checkbox">
                <input
                  id="notifications-enabled-checkbox"
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                />
                <span>Enable incident webhook delivery</span>
              </label>
            </div>
            {actionError !== null && (
              <p role="alert" className="form-error">
                {actionError}
              </p>
            )}
            {actionSuccess !== null && (
              <p role="status" aria-live="polite" className="form-success">
                {actionSuccess}
              </p>
            )}
            <div className="form-actions" style={{ gap: '0.5rem' }}>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? 'Saving…' : 'Save settings'}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={testing || webhookUrl.trim().length === 0}
                onClick={() => void handleSendTest()}
              >
                {testing ? 'Sending test…' : 'Send test notification'}
              </button>
            </div>
          </form>

          <div className="detail-section" style={{ marginTop: '1.5rem' }}>
            <h3>Recent deliveries</h3>
            {deliveries.length === 0 ? (
              <p className="empty-state">
                No webhook deliveries recorded yet. Save a webhook URL and send a test notification
                to verify connectivity.
              </p>
            ) : (
              <div className="table-scroll">
                <table className="data-table" data-testid="notification-deliveries-table">
                  <thead>
                    <tr>
                      <th scope="col">Time</th>
                      <th scope="col">Event</th>
                      <th scope="col">Service</th>
                      <th scope="col">Status</th>
                      <th scope="col">Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {deliveries.map((d) => {
                      const svcLabel =
                        d.serviceId !== null
                          ? (serviceNameById[d.serviceId] ?? d.serviceId)
                          : '—';
                      return (
                        <tr key={d.id}>
                          <td className="tabular">{formatAttemptTime(d.attemptedAt)}</td>
                          <td>{EVENT_LABELS[d.eventType]}</td>
                          <td>{svcLabel}</td>
                          <td>
                            <span
                              className="status-pill"
                              data-status={d.status === 'delivered' ? 'healthy' : 'stale'}
                            >
                              {d.status === 'delivered' ? 'Delivered' : 'Failed'}
                            </span>
                          </td>
                          <td>
                            {d.status === 'delivered'
                              ? `HTTP ${String(d.httpStatus ?? 200)}`
                              : (d.errorMessage ?? `HTTP ${String(d.httpStatus ?? 'error')}`)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
