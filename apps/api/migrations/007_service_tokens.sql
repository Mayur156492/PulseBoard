-- 007_service_tokens
--
-- Scoped service ingestion tokens for Milestone 9 (Authentication & Authorization).
--
-- Security design:
-- - Only the SHA-256 hex digest (`token_hash`) is stored; raw tokens are returned
--   once at creation time and never persisted.
-- - Each token is strictly scoped to a single `service_id` and can only ingest
--   heartbeats and measurements for that service.
-- - Revocation sets `revoked_at` and immediately invalidates the token.

CREATE TABLE IF NOT EXISTS service_tokens (
  id         TEXT    NOT NULL PRIMARY KEY,
  service_id TEXT    NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  label      TEXT    NOT NULL,
  token_hash TEXT    NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_service_tokens_service
  ON service_tokens (service_id, created_at DESC);
