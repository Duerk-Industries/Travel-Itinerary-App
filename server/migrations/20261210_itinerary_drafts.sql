-- Itinerary drafts (docs/implementation_plans/mcp-a2a-agent-integration-plan.md §5).
-- Each table keeps the columns that queries, ordering and uniqueness need, and the rest of the
-- record in `data` (the same shape Firestore stores), so both adapters share one record format.
CREATE TABLE IF NOT EXISTS itinerary_drafts (
  id UUID PRIMARY KEY,
  trip_id UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  created_by UUID NOT NULL,
  visibility TEXT NOT NULL,
  status TEXT NOT NULL,
  latest_revision INTEGER NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  data JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS itinerary_drafts_trip_updated ON itinerary_drafts(trip_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS itinerary_drafts_status_updated ON itinerary_drafts(status, updated_at);

-- One row per revision. `base` is the live-trip projection the revision was written against
-- (server-only; never returned by an API).
CREATE TABLE IF NOT EXISTS itinerary_draft_revisions (
  draft_id UUID NOT NULL REFERENCES itinerary_drafts(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  trip_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  data JSONB NOT NULL,
  base JSONB NOT NULL,
  PRIMARY KEY (draft_id, revision)
);

-- Apply receipts. `idempotency_hash` = sha256(actor, trip, operationKey): a retry finds the receipt.
CREATE TABLE IF NOT EXISTS itinerary_draft_applications (
  id UUID PRIMARY KEY,
  draft_id UUID NOT NULL REFERENCES itinerary_drafts(id) ON DELETE CASCADE,
  trip_id UUID NOT NULL,
  idempotency_hash TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL,
  data JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS itinerary_draft_applications_draft ON itinerary_draft_applications(draft_id, created_at DESC);

-- Server lineage key -> the one live record it created. The primary key is what stops two
-- drafts (or two forks) racing to apply the same logical item from creating two live rows.
CREATE TABLE IF NOT EXISTS itinerary_draft_lineage (
  trip_id UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  lineage_key TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  draft_id UUID NOT NULL,
  application_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (trip_id, lineage_key)
);

CREATE TABLE IF NOT EXISTS itinerary_draft_feedback (
  draft_id UUID NOT NULL REFERENCES itinerary_drafts(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL,
  trip_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  data JSONB NOT NULL,
  PRIMARY KEY (draft_id, sequence)
);

-- Events written in the same transaction as the change they describe; a leased dispatcher
-- delivers them after commit (notifications, blog sync, realtime refresh).
CREATE TABLE IF NOT EXISTS domain_event_outbox (
  id UUID PRIMARY KEY,
  kind TEXT NOT NULL,
  trip_id UUID NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE,
  pending BOOLEAN NOT NULL DEFAULT TRUE,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL,
  lease_owner TEXT,
  lease_expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL,
  dispatched_at TIMESTAMPTZ,
  last_error TEXT,
  data JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS domain_event_outbox_pending ON domain_event_outbox(pending, next_attempt_at);

-- Estimates are never the actual cost and never an expense.
ALTER TABLE tours ADD COLUMN IF NOT EXISTS estimated_cost NUMERIC;
ALTER TABLE tours ADD COLUMN IF NOT EXISTS estimated_cost_currency TEXT;
ALTER TABLE itinerary_details ADD COLUMN IF NOT EXISTS estimated_cost NUMERIC;
ALTER TABLE itinerary_details ADD COLUMN IF NOT EXISTS estimated_cost_currency TEXT;
-- Per-day theme lines keyed by 1-based day number.
ALTER TABLE itineraries ADD COLUMN IF NOT EXISTS day_themes JSONB;
