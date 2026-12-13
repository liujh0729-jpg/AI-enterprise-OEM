CREATE TABLE IF NOT EXISTS private_channels (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  name TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  listed INTEGER NOT NULL DEFAULT 1,
  entry_url TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS private_channels_room ON private_channels(room_id);

CREATE TABLE IF NOT EXISTS private_channel_invites (
  code_hash TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES private_channels(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  max_uses INTEGER NOT NULL DEFAULT 1,
  used_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS private_channel_subscribers (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES private_channels(id) ON DELETE CASCADE,
  subscriber_world_id TEXT NOT NULL DEFAULT '',
  subscriber_name TEXT NOT NULL DEFAULT '',
  subscriber_public_key TEXT NOT NULL DEFAULT '',
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS private_channel_subscribers_channel ON private_channel_subscribers(channel_id);

CREATE TABLE IF NOT EXISTS private_channel_subscriptions (
  channel_id TEXT PRIMARY KEY,
  entry_url TEXT NOT NULL,
  token TEXT NOT NULL,
  card_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS private_channel_messages (
  channel_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(channel_id, message_id)
);

CREATE TABLE IF NOT EXISTS channel_cards_cache (
  id TEXT PRIMARY KEY,
  host_world_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  entry_url TEXT NOT NULL,
  public_key TEXT NOT NULL,
  signature TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);
