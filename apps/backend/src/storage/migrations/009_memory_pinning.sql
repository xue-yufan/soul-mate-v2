ALTER TABLE memory_facts ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE memory_facts ADD COLUMN pinned_at TEXT;

CREATE INDEX IF NOT EXISTS idx_facts_active_pinned
  ON memory_facts(status, pinned, updated_at);
