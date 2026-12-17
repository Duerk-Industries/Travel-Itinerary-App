-- OAuth for outside AI assistants (docs/implementation_plans/mcp-a2a-agent-integration-plan.md §6,
-- implementation plan Phase 2). The authorization server is oidc-provider (Phase 0 record §0.3).
--
-- oauth_records holds every oidc-provider model (Client, Session, Interaction, AuthorizationCode,
-- AccessToken, RefreshToken, Grant, ...). The id column is the SHA-256 of the model id, so a token,
-- code or interaction id is never stored in readable form. Single use (codes, refresh rotation) is
-- a conditional UPDATE on consumed_at.
CREATE TABLE IF NOT EXISTS oauth_records (
  model TEXT NOT NULL,
  id_hash TEXT NOT NULL,
  payload JSONB NOT NULL,
  grant_id TEXT,
  uid_hash TEXT,
  expires_at TIMESTAMPTZ,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (model, id_hash)
);
CREATE INDEX IF NOT EXISTS idx_oauth_records_grant ON oauth_records (model, grant_id);
CREATE INDEX IF NOT EXISTS idx_oauth_records_uid ON oauth_records (model, uid_hash);
CREATE INDEX IF NOT EXISTS idx_oauth_records_expiry ON oauth_records (expires_at);

-- One row per oidc-provider grant: what a person allowed one client to do. Trip selection and
-- revocation live here, so they apply on the next request whatever tokens exist.
CREATE TABLE IF NOT EXISTS agent_grants (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  resource TEXT NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL,
  data JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_grants_user ON agent_grants (user_id, created_at DESC);
