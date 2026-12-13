CREATE TABLE IF NOT EXISTS social_identities (
  id TEXT PRIMARY KEY,
  public_key TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  bio TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS social_devices (
  id TEXT PRIMARY KEY,
  identity_id TEXT NOT NULL REFERENCES social_identities(id) ON DELETE CASCADE,
  public_key TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS social_channels (
  id TEXT PRIMARY KEY,
  identity_id TEXT NOT NULL REFERENCES social_identities(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'PUBLIC' CHECK(visibility IN ('PUBLIC','FOLLOWERS','FRIENDS','PRIVATE')),
  comment_policy TEXT NOT NULL DEFAULT 'OPEN' CHECK(comment_policy IN ('CLOSED','OPEN','MODERATED','SUBSCRIBERS')),
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS social_contents (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES social_channels(id) ON DELETE CASCADE,
  identity_id TEXT NOT NULL REFERENCES social_identities(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('article','gallery','video','audio','file','live','event','blog','page')),
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'PUBLIC' CHECK(visibility IN ('PUBLIC','FOLLOWERS','FRIENDS','PRIVATE')),
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS social_content_revisions (
  content_id TEXT NOT NULL REFERENCES social_contents(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  event_hash TEXT NOT NULL,
  previous_hash TEXT,
  signature TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(content_id, revision)
);

CREATE TABLE IF NOT EXISTS social_assets (
  id TEXT PRIMARY KEY,
  identity_id TEXT NOT NULL REFERENCES social_identities(id) ON DELETE CASCADE,
  file_id TEXT NOT NULL REFERENCES files(id) ON DELETE RESTRICT,
  name TEXT NOT NULL DEFAULT '',
  alt_text TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS social_subscriptions (
  id TEXT PRIMARY KEY,
  channel_address TEXT NOT NULL,
  public_key TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  folder TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  UNIQUE(channel_address, public_key)
);

CREATE TABLE IF NOT EXISTS social_comments (
  id TEXT PRIMARY KEY,
  content_id TEXT NOT NULL REFERENCES social_contents(id) ON DELETE CASCADE,
  identity_id TEXT NOT NULL REFERENCES social_identities(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES social_comments(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'APPROVED' CHECK(status IN ('PENDING','APPROVED','REJECTED')),
  event_hash TEXT NOT NULL,
  signature TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  moderated_at INTEGER
);

CREATE TABLE IF NOT EXISTS social_outbox (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  event_hash TEXT NOT NULL,
  signature TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  sent_at INTEGER
);

CREATE TABLE IF NOT EXISTS social_chat_conversations (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('PRIVATE','BOT')),
  peer_identity TEXT NOT NULL DEFAULT '',
  peer_name TEXT NOT NULL DEFAULT '',
  bot_id TEXT REFERENCES social_bots(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS social_chat_members (
  conversation_id TEXT NOT NULL REFERENCES social_chat_conversations(id) ON DELETE CASCADE,
  identity_id TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  joined_at INTEGER NOT NULL,
  PRIMARY KEY(conversation_id, identity_id)
);

CREATE TABLE IF NOT EXISTS social_chat_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES social_chat_conversations(id) ON DELETE CASCADE,
  sender_identity TEXT NOT NULL,
  sender_sequence INTEGER NOT NULL,
  body TEXT NOT NULL,
  previous_event_hash TEXT,
  event_hash TEXT NOT NULL UNIQUE,
  signature TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  acked_at INTEGER,
  UNIQUE(conversation_id, sender_identity, sender_sequence)
);

CREATE TABLE IF NOT EXISTS social_chat_receipts (
  message_id TEXT NOT NULL REFERENCES social_chat_messages(id) ON DELETE CASCADE,
  identity_id TEXT NOT NULL,
  acked_at INTEGER NOT NULL,
  PRIMARY KEY(message_id, identity_id)
);

CREATE TABLE IF NOT EXISTS social_bots (
  id TEXT PRIMARY KEY,
  owner_identity TEXT NOT NULL,
  public_key TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'PRIVATE' CHECK(visibility IN ('PRIVATE','CHANNEL','PUBLIC')),
  manifest_json TEXT NOT NULL,
  signature TEXT NOT NULL,
  installed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revoked_at INTEGER
);

CREATE TABLE IF NOT EXISTS bot_grants (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES social_bots(id) ON DELETE CASCADE,
  grantee_identity TEXT NOT NULL,
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  knowledge_scope_json TEXT NOT NULL DEFAULT '[]',
  token_budget INTEGER NOT NULL DEFAULT 10000,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','REVOKED')),
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);

CREATE TABLE IF NOT EXISTS bot_actions (
  id TEXT PRIMARY KEY,
  bot_id TEXT REFERENCES social_bots(id) ON DELETE CASCADE,
  conversation_id TEXT REFERENCES social_chat_conversations(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK(status IN ('PENDING','APPROVED','DENIED','EXECUTED','FAILED')),
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  decided_at INTEGER
);

CREATE INDEX IF NOT EXISTS social_contents_channel ON social_contents(channel_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS social_comments_content ON social_comments(content_id, created_at);
CREATE INDEX IF NOT EXISTS social_outbox_pending ON social_outbox(sent_at, created_at);
CREATE INDEX IF NOT EXISTS social_chat_messages_conversation ON social_chat_messages(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS bot_actions_pending ON bot_actions(status, created_at);
