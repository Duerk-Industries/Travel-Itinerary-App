-- Step 4 of docs/social-feed-and-stories-plan.md: named audiences.
--
-- A blog item limited to some of its author's lists is stored with its own audience value, 'lists',
-- plus the list ids. It is not stored as 'followers', so any filter that has not been taught about
-- lists hides the item from Trip Followers instead of showing it to all of them.
CREATE TABLE IF NOT EXISTS audience_lists (
  id UUID PRIMARY KEY,
  owner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS audience_lists_owner_idx ON audience_lists (owner_user_id);

CREATE TABLE IF NOT EXISTS audience_list_members (
  list_id UUID NOT NULL REFERENCES audience_lists(id) ON DELETE CASCADE,
  member_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  PRIMARY KEY (list_id, member_user_id)
);
CREATE INDEX IF NOT EXISTS audience_list_members_member_idx ON audience_list_members (member_user_id);

ALTER TABLE blog_items ADD COLUMN IF NOT EXISTS audience_list_ids JSONB NOT NULL DEFAULT '[]'::jsonb;

-- The *_constraint_N names are what pg-mem (tests) calls these unnamed checks. Postgres has no such
-- constraints, so there those lines do nothing.
ALTER TABLE blog_items DROP CONSTRAINT IF EXISTS blog_items_audience_check;
ALTER TABLE blog_items DROP CONSTRAINT IF EXISTS blog_items_constraint_1;
ALTER TABLE blog_items ADD CONSTRAINT blog_items_audience_check CHECK (audience IN ('travelers', 'followers', 'public', 'lists'));
ALTER TABLE blog_reactions DROP CONSTRAINT IF EXISTS blog_reactions_audience_check;
ALTER TABLE blog_reactions DROP CONSTRAINT IF EXISTS blog_reactions_constraint_3;
ALTER TABLE blog_reactions ADD CONSTRAINT blog_reactions_audience_check CHECK (audience IN ('travelers', 'followers', 'public', 'lists'));
ALTER TABLE blog_comments DROP CONSTRAINT IF EXISTS blog_comments_audience_check;
ALTER TABLE blog_comments DROP CONSTRAINT IF EXISTS blog_comments_constraint_3;
ALTER TABLE blog_comments ADD CONSTRAINT blog_comments_audience_check CHECK (audience IN ('travelers', 'followers', 'public', 'lists'));
ALTER TABLE blog_engagement_counters DROP CONSTRAINT IF EXISTS blog_engagement_counters_audience_check;
ALTER TABLE blog_engagement_counters DROP CONSTRAINT IF EXISTS blog_engagement_counters_constraint_2;
ALTER TABLE blog_engagement_counters ADD CONSTRAINT blog_engagement_counters_audience_check CHECK (audience IN ('travelers', 'followers', 'public', 'lists'));
