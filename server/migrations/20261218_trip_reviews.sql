CREATE TABLE IF NOT EXISTS trip_review_schedules (
  id TEXT PRIMARY KEY,
  trip_id UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT false,
  due_at BIGINT NOT NULL,
  data JSONB NOT NULL,
  lease_token TEXT,
  lease_until BIGINT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS trip_review_due ON trip_review_schedules(enabled, due_at);
