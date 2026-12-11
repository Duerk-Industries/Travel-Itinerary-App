-- A2A tasks (MCP/A2A plan task 5.2). One row per task an outside agent started. A task belongs to
-- one grant and one trip; every read checks both again. Tasks expire 30 days after they last changed.
CREATE TABLE IF NOT EXISTS a2a_tasks (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL,
  grant_id TEXT NOT NULL,
  trip_id UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  context_id TEXT NOT NULL,
  state TEXT NOT NULL,
  skill TEXT,
  message_id TEXT,
  data JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_a2a_tasks_grant ON a2a_tasks (grant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_a2a_tasks_context ON a2a_tasks (context_id);
CREATE INDEX IF NOT EXISTS idx_a2a_tasks_user ON a2a_tasks (user_id);
CREATE INDEX IF NOT EXISTS idx_a2a_tasks_expiry ON a2a_tasks (expires_at);
