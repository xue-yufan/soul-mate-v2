CREATE TABLE IF NOT EXISTS memory_extraction_jobs (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  user_text TEXT NOT NULL,
  assistant_text TEXT NOT NULL,
  source_user_message_id TEXT,
  source_assistant_message_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK(status IN ('pending', 'processing', 'done', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_memory_extraction_jobs_status
  ON memory_extraction_jobs(status, created_at);
CREATE INDEX IF NOT EXISTS idx_memory_extraction_jobs_source
  ON memory_extraction_jobs(source_user_message_id);
