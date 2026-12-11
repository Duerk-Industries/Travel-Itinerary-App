-- The assistant a traveler chose in their profile (claude, chatgpt, gemini, other). A preference
-- only: it grants nothing, and connecting still needs the OAuth consent screen.
ALTER TABLE users ADD COLUMN IF NOT EXISTS preferred_assistant TEXT;
