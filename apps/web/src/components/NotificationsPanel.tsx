import type {
  NotificationDeliveryRecord,
  NotificationEventType,
} from '@pulseboard/shared';
import { useCallback, useEffect, useState, type FormEvent } from 'react';

import { describeApiError, type ApiClient } from '../api/client.js';
import { formatExactUtc, formatLocalDateTime } from '../utils/format.js';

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
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const [testSuccess, setTestSuccess] = useState<string | null>(null);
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
    setSaveError(null);
    setSaveSuccess(null);
    const trimmed = webhookUrl.trim();
    try {
      const updated = await client.updateNotificationConfig({
        webhookUrl: trimmed,
        enabled,
      });
      setWebhookUrl(updated.webhookUrl);
      setEnabled(updated.enabled);
      setSaveSuccess('Notification settings saved.');
    } catch (error) {
      setSaveError(describeApiError(error));
    } finally {
      setSaving(false);
    }
  };

  const handleSendTest = async (): Promise<void> => {
    setTesting(true);
    setTestError(null);
    setTestSuccess(null);
    try {
      const result = await client.sendTestNotification();
      const { delivery } = result;
      setDeliveries((prev) => [delivery, ...prev].slice(0, 50));
      if (delivery.status === 'delivered') {
        setTestSuccess(
          `Test notification delivered (HTTP ${String(delivery.httpStatus ?? 200)}).`,
        );
      } else {
        setTestError(
          `Test notification failed: ${delivery.errorMessage ?? `HTTP ${String(delivery.httpStatus ?? 'error')}`}`,
        );
      }
    } catch (error) {
      setTestError(describeApiError(error));
    } finally {
      setTesting(false);
    }
  };

  return (
    <section className="panel notifications-panel" aria-labelledby="notifications-heading" data-testid="notifications-panel">
      <div className="panel-header">
        <h2 id="notifications-heading">Incident notifications</h2>
      </div>

      {loading && deliveries.length === 0 ? (
        <p className="state-message">Loading notification settings…</p>
      ) : loadError !== null ? (
        <div role="alert" className="error-recovery-box">
          <p className="state-message">{loadError}</p>
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            onClick={() => void loadData()}
          >
            Retry
          </button>
        </div>
      ) : (
        <div className="notifications-stack grid-12">
          <section className="notif-section col-span-7" aria-labelledby="webhook-config-heading">
            <h3 id="webhook-config-heading">Webhook configuration</h3>
            <form className="notif-form" onSubmit={(e) => void handleSave(e)} noValidate>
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
              <div className="notif-config-footer">
                <label className="checkbox-label" htmlFor="notifications-enabled-checkbox">
                  <input
                    id="notifications-enabled-checkbox"
                    type="checkbox"
                    checked={enabled}
                    onChange={(e) => setEnabled(e.target.checked)}
                  />
                  <span>Enable incident webhook delivery</span>
                </label>
                <button type="submit" className="btn btn-primary btn-compact" disabled={saving}>
                  {saving ? 'Saving…' : 'Save settings'}
                </button>
              </div>
              {saveError !== null && (
                <p role="alert" className="form-error notif-wrap-text">
                  {saveError}
                </p>
              )}
              {saveSuccess !== null && (
                <p role="status" aria-live="polite" className="form-success">
                  {saveSuccess}
                </p>
              )}
            </form>
          </section>

          <section className="notif-section notif-test-section col-span-5" aria-labelledby="webhook-test-heading">
            <div className="notif-test-row">
              <div>
                <h3 id="webhook-test-heading">Test delivery</h3>
                <p className="panel-subtitle">
                  Send a test event to the saved webhook destination without affecting incidents.
                </p>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-compact"
                disabled={testing || webhookUrl.trim().length === 0}
                onClick={() => void handleSendTest()}
              >
                {testing ? 'Sending test…' : 'Send test notification'}
              </button>
            </div>
            {testError !== null && (
              <p role="alert" className="form-error notif-wrap-text">
                {testError}
              </p>
            )}
            {testSuccess !== null && (
              <p role="status" aria-live="polite" className="form-success">
                {testSuccess}
              </p>
            )}
          </section>

          <section className="sub-section notif-history-section col-span-12" aria-labelledby="deliveries-heading">
            <div className="sub-section-header">
              <h3 id="deliveries-heading">Delivery history</h3>
              <button
                type="button"
                className="btn btn-secondary btn-compact"
                onClick={() => void loadData()}
                disabled={loading}
              >
                Refresh log
              </button>
            </div>
            {deliveries.length === 0 ? (
              <p className="empty-inline">
                No deliveries recorded yet. Save a webhook URL and run a test delivery above.
              </p>
            ) : (
              <div className="table-well">
                <table className="data-table notif-deliveries-table" data-testid="notification-deliveries-table">
                  <thead>
                    <tr>
                      <th scope="col">Status</th>
                      <th scope="col">Time</th>
                      <th scope="col">Event</th>
                      <th scope="col">Service</th>
                      <th scope="col">Result</th>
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
                          <td className="notif-col-status">
                            <span
                              className="status-pill"
                              data-status={d.status === 'delivered' ? 'healthy' : 'stale'}
                            >
                              {d.status === 'delivered' ? 'Delivered' : 'Failed'}
                            </span>
                          </td>
                          <td
                            className="tabular notif-col-time"
                            title={formatExactUtc(d.attemptedAt)}
                          >
                            {formatLocalDateTime(d.attemptedAt)}
                          </td>
                          <td className="notif-col-event">{EVENT_LABELS[d.eventType]}</td>
                          <td className="notif-wrap-text notif-col-service">{svcLabel}</td>
                          <td className="notif-wrap-text notif-col-result" data-testid="delivery-result-cell">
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
          </section>
        </div>
      )}
    </section>
  );
}
