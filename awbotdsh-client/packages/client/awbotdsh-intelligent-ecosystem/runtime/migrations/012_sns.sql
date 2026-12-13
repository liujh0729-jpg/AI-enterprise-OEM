-- 010_sns.sql — 统一 Feed、回应、转发、收藏、故事、举报、分片清单

CREATE TABLE IF NOT EXISTS content_reactions (
  content_id TEXT NOT NULL,
  world_user_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('like','love','haha','wow','sad','care','custom')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (content_id, world_user_id)
);
CREATE INDEX IF NOT EXISTS idx_reactions_content ON content_reactions(content_id, kind);

CREATE TABLE IF NOT EXISTS content_shares (
  id TEXT PRIMARY KEY,
  content_id TEXT NOT NULL,
  world_user_id TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'PUBLIC' CHECK (visibility IN ('PUBLIC','FOLLOWERS','FRIENDS')),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shares_feed ON content_shares(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shares_content ON content_shares(content_id);

CREATE TABLE IF NOT EXISTS content_saves (
  content_id TEXT NOT NULL,
  world_user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (content_id, world_user_id)
);

CREATE TABLE IF NOT EXISTS content_hidden (
  content_id TEXT NOT NULL,
  world_user_id TEXT NOT NULL,
  until_at INTEGER NOT NULL,
  PRIMARY KEY (content_id, world_user_id)
);

CREATE TABLE IF NOT EXISTS content_reports (
  id TEXT PRIMARY KEY,
  content_id TEXT NOT NULL,
  reporter_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','RESOLVED','DISMISSED')),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS stories (
  id TEXT PRIMARY KEY,
  world_user_id TEXT NOT NULL,
  media_file_id TEXT,
  caption TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'FRIENDS' CHECK (visibility IN ('PUBLIC','FOLLOWERS','FRIENDS')),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_stories_live ON stories(expires_at);

CREATE TABLE IF NOT EXISTS shard_manifest (
  id TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  root_hash TEXT NOT NULL,
  manifest_json TEXT NOT NULL,
  signature TEXT,
  updated_at INTEGER NOT NULL
);

ALTER TABLE contents ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
