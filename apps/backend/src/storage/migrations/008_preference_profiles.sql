CREATE TABLE IF NOT EXISTS preference_profiles (
  topic_key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  type TEXT NOT NULL,
  score REAL NOT NULL,
  confidence REAL NOT NULL,
  signal_count INTEGER NOT NULL,
  source_fact_ids TEXT NOT NULL,
  source_contents TEXT NOT NULL,
  last_signal_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_preference_profiles_score
  ON preference_profiles(score DESC, updated_at DESC);

CREATE TABLE IF NOT EXISTS suggestion_events (
  id TEXT PRIMARY KEY,
  profile_key TEXT NOT NULL,
  suggestion TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'shown'
    CHECK(status IN ('shown', 'accepted', 'rejected', 'ignored')),
  user_text TEXT,
  turn_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_suggestion_events_profile
  ON suggestion_events(profile_key, created_at);
