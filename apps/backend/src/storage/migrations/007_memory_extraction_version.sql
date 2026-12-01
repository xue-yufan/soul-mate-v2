ALTER TABLE memory_extraction_jobs
  ADD COLUMN extractor_version INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_memory_extraction_jobs_version
  ON memory_extraction_jobs(status, extractor_version, created_at);
