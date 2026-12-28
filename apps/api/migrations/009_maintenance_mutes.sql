CREATE TABLE IF NOT EXISTS service_mutes (
  id TEXT PRIMARY KEY,
  service_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  muted_until INTEGER NOT NULL,
  reason TEXT,
  created_at INTEGER NOT NULL,
  ended_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_service_mutes_service_active
  ON service_mutes (service_id, ended_at, muted_until DESC);
