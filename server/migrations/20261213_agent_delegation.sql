-- Delegated apply and share requests for outside assistants (implementation plan Phase 4).
--
-- agent_trip_settings: the per-trip owner switch "Let connected models apply changes directly".
-- agent_direct_apply_approvals: the group owner's approval of ONE connection (grant) on ONE trip.
--   Each row records who approved; it only counts while that person is still the group owner.
-- agent_share_requests: a share (follow-code link or invites) an assistant asked for. Nothing is
--   published or sent until the group owner approves it in the app.
CREATE TABLE IF NOT EXISTS agent_trip_settings (
  trip_id UUID PRIMARY KEY REFERENCES trips(id) ON DELETE CASCADE,
  allow_direct_apply BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_direct_apply_approvals (
  trip_id UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  grant_id TEXT NOT NULL,
  approved_by UUID NOT NULL,
  approved_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  PRIMARY KEY (trip_id, grant_id)
);

CREATE TABLE IF NOT EXISTS agent_share_requests (
  id TEXT PRIMARY KEY,
  trip_id UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  requested_by UUID NOT NULL,
  request_hash TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  data JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_share_requests_trip ON agent_share_requests (trip_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_share_requests_user ON agent_share_requests (requested_by);
