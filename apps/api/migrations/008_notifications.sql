-- 008_notifications
--
-- Configurable webhook destination and persistent delivery log for Milestone Task 1.

CREATE TABLE IF NOT EXISTS notification_settings (
  id          TEXT    NOT NULL PRIMARY KEY,
  webhook_url TEXT    NOT NULL,
  enabled     INTEGER NOT NULL DEFAULT 1,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS notification_deliveries (
  id           TEXT    NOT NULL PRIMARY KEY,
  event_type   TEXT    NOT NULL CHECK (event_type IN ('incident.opened', 'incident.resolved', 'test')),
  incident_id  TEXT,
  service_id   TEXT,
  target_url   TEXT    NOT NULL,
  status       TEXT    NOT NULL CHECK (status IN ('delivered', 'failed')),
  http_status  INTEGER,
  error_msg    TEXT,
  attempted_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_notification_deliveries_time
  ON notification_deliveries (attempted_at DESC, id COLLATE BINARY DESC);
