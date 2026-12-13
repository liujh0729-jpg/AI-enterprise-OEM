CREATE TABLE IF NOT EXISTS public_events (
  id TEXT PRIMARY KEY,
  host_world_id TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  start_at INTEGER NOT NULL,
  end_at INTEGER NULL,
  capacity INTEGER NOT NULL DEFAULT 0,
  entry_url TEXT NULL,
  public_key TEXT NOT NULL,
  signature TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS public_events_start ON public_events(start_at);

CREATE TABLE IF NOT EXISTS event_signups (
  event_id TEXT NOT NULL REFERENCES public_events(id) ON DELETE CASCADE,
  world_user_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  ticket_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(event_id, world_user_id)
);
