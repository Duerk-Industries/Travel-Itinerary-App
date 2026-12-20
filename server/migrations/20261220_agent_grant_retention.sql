-- Bounded cleanup of assistant consent records 30 days after revocation.
CREATE INDEX IF NOT EXISTS idx_agent_grants_revoked ON agent_grants (revoked_at, id);
