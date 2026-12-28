CREATE TABLE IF NOT EXISTS change_markers (
  id TEXT PRIMARY KEY,
  service_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('deployment', 'config')),
  title TEXT NOT NULL,
  version TEXT,
  timestamp INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_change_markers_service_time
  ON change_markers (service_id, timestamp DESC, id COLLATE BINARY DESC);
