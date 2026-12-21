-- When a password change ended older sessions (epoch milliseconds).
ALTER TABLE web_users ADD COLUMN IF NOT EXISTS sessions_valid_after BIGINT;
