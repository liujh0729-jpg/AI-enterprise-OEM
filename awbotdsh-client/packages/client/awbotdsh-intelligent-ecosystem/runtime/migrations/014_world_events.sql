CREATE TABLE IF NOT EXISTS world_events (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  url TEXT NULL,
  published_at INTEGER NOT NULL,
  fetched_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS world_events_feed ON world_events(published_at);

CREATE TABLE IF NOT EXISTS world_event_reads (
  event_id TEXT NOT NULL REFERENCES world_events(id) ON DELETE CASCADE,
  world_user_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  read_at INTEGER NOT NULL,
  PRIMARY KEY(event_id, world_user_id)
);
