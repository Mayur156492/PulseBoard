-- 005_metric_rules
--
-- Deterministic metric threshold rules and per-(service_id, incident_type)
-- open-incident uniqueness for Milestone 7.
--
-- Design:
-- - metric_rules stores one deterministic threshold rule per (service_id, metric).
-- - Replacing idx_incidents_open_service with idx_incidents_open_service_type
--   preserves at-most-one open SERVICE_STALE incident per service while also
--   allowing an independent open METRIC_THRESHOLD incident for the same service.

CREATE TABLE IF NOT EXISTS metric_rules (
  id          TEXT    NOT NULL PRIMARY KEY,
  service_id  TEXT    NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  metric      TEXT    NOT NULL,
  operator    TEXT    NOT NULL CHECK (operator IN ('gt', 'gte', 'lt', 'lte')),
  threshold   REAL    NOT NULL,
  window_ms   INTEGER NOT NULL CHECK (window_ms > 0),
  min_samples INTEGER NOT NULL DEFAULT 1 CHECK (min_samples >= 1),
  created_at  INTEGER NOT NULL,
  UNIQUE (service_id, metric)
);

CREATE INDEX IF NOT EXISTS idx_metric_rules_service
  ON metric_rules (service_id, metric);

DROP INDEX IF EXISTS idx_incidents_open_service;

CREATE UNIQUE INDEX IF NOT EXISTS idx_incidents_open_service_type
  ON incidents (service_id, incident_type)
  WHERE status = 'open';
