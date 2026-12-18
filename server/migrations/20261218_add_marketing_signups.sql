-- People who asked for trip-planning tips and launch news from the public homepage. One row per
-- email address (stored lowercased). unsubscribe_token goes in every email so the link can
-- unsubscribe without signing in; unsubscribed_at set means do not email.
CREATE TABLE IF NOT EXISTS marketing_signups (
  email TEXT PRIMARY KEY,
  source TEXT NOT NULL DEFAULT 'homepage',
  consent_text TEXT NOT NULL,
  unsubscribe_token TEXT NOT NULL UNIQUE,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  unsubscribed_at TIMESTAMP
);
