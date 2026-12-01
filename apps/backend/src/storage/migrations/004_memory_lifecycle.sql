ALTER TABLE memory_facts ADD COLUMN subject TEXT;
ALTER TABLE memory_facts ADD COLUMN confidence REAL NOT NULL DEFAULT 0.5;
ALTER TABLE memory_facts ADD COLUMN last_confirmed_at TEXT;
ALTER TABLE memory_facts ADD COLUMN source_user_message_id TEXT;
ALTER TABLE memory_facts ADD COLUMN source_assistant_message_id TEXT;
ALTER TABLE memory_facts ADD COLUMN superseded_by TEXT;

UPDATE memory_facts
SET last_confirmed_at = updated_at
WHERE last_confirmed_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_facts_active_subject
  ON memory_facts(status, type, subject);
CREATE INDEX IF NOT EXISTS idx_facts_superseded_by
  ON memory_facts(superseded_by);
