-- List-limited items, comments and reactions become travelers-only: never wider than they were.
UPDATE blog_items SET audience = 'travelers' WHERE audience = 'lists';
UPDATE blog_reactions SET audience = 'travelers' WHERE audience = 'lists';
UPDATE blog_comments SET audience = 'travelers' WHERE audience = 'lists';
-- Counters are derived data; the counter reconciliation job rebuilds the 'travelers' rows.
DELETE FROM blog_engagement_counters WHERE audience = 'lists';
ALTER TABLE blog_items DROP CONSTRAINT IF EXISTS blog_items_audience_check;
ALTER TABLE blog_items ADD CONSTRAINT blog_items_audience_check CHECK (audience IN ('travelers', 'followers', 'public'));
ALTER TABLE blog_reactions DROP CONSTRAINT IF EXISTS blog_reactions_audience_check;
ALTER TABLE blog_reactions ADD CONSTRAINT blog_reactions_audience_check CHECK (audience IN ('travelers', 'followers', 'public'));
ALTER TABLE blog_comments DROP CONSTRAINT IF EXISTS blog_comments_audience_check;
ALTER TABLE blog_comments ADD CONSTRAINT blog_comments_audience_check CHECK (audience IN ('travelers', 'followers', 'public'));
ALTER TABLE blog_engagement_counters DROP CONSTRAINT IF EXISTS blog_engagement_counters_audience_check;
ALTER TABLE blog_engagement_counters ADD CONSTRAINT blog_engagement_counters_audience_check CHECK (audience IN ('travelers', 'followers', 'public'));
ALTER TABLE blog_items DROP COLUMN IF EXISTS audience_list_ids;
DROP TABLE IF EXISTS audience_list_members;
DROP TABLE IF EXISTS audience_lists;
