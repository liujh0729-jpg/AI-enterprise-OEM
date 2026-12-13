ALTER TABLE social_subscriptions ADD COLUMN synced_at INTEGER;

CREATE TABLE IF NOT EXISTS social_remote_contents (
  subscription_id TEXT NOT NULL REFERENCES social_subscriptions(id) ON DELETE CASCADE,
  remote_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL,
  revision INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  event_hash TEXT NOT NULL,
  previous_hash TEXT,
  signature TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY(subscription_id, remote_id)
);

CREATE INDEX IF NOT EXISTS social_remote_contents_feed ON social_remote_contents(subscription_id, updated_at DESC);