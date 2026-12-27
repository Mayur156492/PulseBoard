-- 006_service_dependencies
--
-- Directed service dependency graph for Milestone 8.
--
-- Design:
-- - Each row (service_id, depends_on_service_id) means `service_id` depends on
--   `depends_on_service_id`.
-- - Self-dependencies are prevented at the database boundary via CHECK.
-- - Multi-hop cycles are prevented deterministically in the application service
--   before insertion.

CREATE TABLE IF NOT EXISTS service_dependencies (
  service_id            TEXT    NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  depends_on_service_id TEXT    NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  created_at            INTEGER NOT NULL,
  PRIMARY KEY (service_id, depends_on_service_id),
  CHECK (service_id <> depends_on_service_id)
);

CREATE INDEX IF NOT EXISTS idx_service_dependencies_target
  ON service_dependencies (depends_on_service_id, service_id);
