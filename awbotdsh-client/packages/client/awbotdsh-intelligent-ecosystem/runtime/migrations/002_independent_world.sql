-- Independent local-first small world schema.
-- Existing 001 tables (contents/content_assets/files/channels/chat_*) are retained.

CREATE TABLE IF NOT EXISTS world_users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  avatar_url TEXT NULL,
  role TEXT NOT NULL CHECK(role IN ('OWNER','MEMBER')),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','DISABLED','REMOVED')),
  registration_source TEXT NOT NULL DEFAULT 'OWNER_SETUP',
  created_at INTEGER NOT NULL,
  last_login_at INTEGER NULL,
  last_seen_at INTEGER NULL,
  updated_at INTEGER NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS world_users_one_owner ON world_users(role) WHERE role='OWNER';
CREATE INDEX IF NOT EXISTS world_users_status ON world_users(status);

CREATE TABLE IF NOT EXISTS world_sessions (
  id_hash TEXT PRIMARY KEY,
  world_user_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  csrf_token_hash TEXT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS world_sessions_user ON world_sessions(world_user_id, expires_at);
CREATE INDEX IF NOT EXISTS world_sessions_expiry ON world_sessions(expires_at);

CREATE TABLE IF NOT EXISTS world_unlock_sessions (
  id_hash TEXT PRIMARY KEY,
  password_version INTEGER NOT NULL DEFAULT 0,
  ip_hash TEXT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS world_unlock_expiry ON world_unlock_sessions(expires_at);

CREATE TABLE IF NOT EXISTS owner_aiworkin_connection (
  id INTEGER PRIMARY KEY CHECK(id=1),
  credential_ref TEXT NULL,
  key_suffix TEXT NULL,
  remote_user_id TEXT NULL,
  remote_display_name TEXT NULL,
  status TEXT NOT NULL DEFAULT 'DISABLED' CHECK(status IN ('ACTIVE','INVALID','DISABLED')),
  profile_publish_enabled INTEGER NOT NULL DEFAULT 0,
  heartbeat_enabled INTEGER NOT NULL DEFAULT 0,
  heartbeat_interval_seconds INTEGER NOT NULL DEFAULT 30,
  heartbeat_seq INTEGER NOT NULL DEFAULT 0,
  last_ack_seq INTEGER NOT NULL DEFAULT 0,
  card_version INTEGER NOT NULL DEFAULT 0,
  peer_fanout INTEGER NOT NULL DEFAULT 4,
  publish_region_enabled INTEGER NOT NULL DEFAULT 0,
  public_entry_url TEXT NULL,
  last_verified_at INTEGER NULL,
  last_sync_at INTEGER NULL,
  profile_published_at INTEGER NULL,
  last_heartbeat_at INTEGER NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS publish_links (
  content_id TEXT PRIMARY KEY REFERENCES contents(id) ON DELETE CASCADE,
  remote_article_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','PUBLISHED','FAILED','REMOVED')),
  last_published_at INTEGER NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS registration_invites (
  code_hash TEXT PRIMARY KEY,
  created_by_world_user_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'MEMBER' CHECK(role='MEMBER'),
  expires_at INTEGER NOT NULL,
  used_by_world_user_id TEXT NULL REFERENCES world_users(id) ON DELETE SET NULL,
  used_at INTEGER NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS registration_invites_expiry ON registration_invites(expires_at, used_at);

CREATE TABLE IF NOT EXISTS world_follows (
  follower_world_user_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  followee_world_user_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(follower_world_user_id, followee_world_user_id),
  CHECK(follower_world_user_id <> followee_world_user_id)
);
CREATE INDEX IF NOT EXISTS world_follows_followee ON world_follows(followee_world_user_id);

CREATE TABLE IF NOT EXISTS world_friendships (
  user_a_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  user_b_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','ACTIVE','REMOVED')),
  requested_by TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(user_a_id, user_b_id),
  CHECK(user_a_id <> user_b_id)
);
CREATE INDEX IF NOT EXISTS world_friendships_b ON world_friendships(user_b_id, status);

CREATE TABLE IF NOT EXISTS world_blocks (
  blocker_world_user_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  blocked_world_user_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(blocker_world_user_id, blocked_world_user_id),
  CHECK(blocker_world_user_id <> blocked_world_user_id)
);

CREATE TABLE IF NOT EXISTS content_comments (
  id TEXT PRIMARY KEY,
  content_id TEXT NOT NULL REFERENCES contents(id) ON DELETE CASCADE,
  author_world_user_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  author_name_snapshot TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  masked INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'VISIBLE' CHECK(status IN ('VISIBLE','DELETED')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER NULL
);
CREATE INDEX IF NOT EXISTS content_comments_content ON content_comments(content_id, created_at);
CREATE INDEX IF NOT EXISTS content_comments_author ON content_comments(author_world_user_id, created_at);

CREATE TABLE IF NOT EXISTS world_accounts (
  id TEXT PRIMARY KEY,
  world_user_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  value TEXT NOT NULL,
  href TEXT NULL,
  visibility TEXT NOT NULL DEFAULT 'PUBLIC' CHECK(visibility IN ('PUBLIC','FOLLOWERS','FRIENDS','PRIVATE')),
  enabled INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS world_accounts_user ON world_accounts(world_user_id, sort);

CREATE TABLE IF NOT EXISTS chat_rooms (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  room_type TEXT NOT NULL DEFAULT 'STANDALONE' CHECK(room_type IN ('STANDALONE','LIVE')),
  visibility TEXT NOT NULL DEFAULT 'MEMBERS' CHECK(visibility IN ('MEMBERS','FRIENDS','PUBLIC_READ')),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','ARCHIVED','CLOSED')),
  owner_world_user_id TEXT NULL REFERENCES world_users(id) ON DELETE SET NULL,
  live_session_id TEXT NULL,
  retention_messages INTEGER NOT NULL DEFAULT 500,
  retention_days INTEGER NOT NULL DEFAULT 30,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_rooms_status ON chat_rooms(status, created_at);

CREATE TABLE IF NOT EXISTS chat_room_members (
  room_id TEXT NOT NULL REFERENCES chat_rooms(id) ON DELETE CASCADE,
  world_user_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'MEMBER',
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','MUTED','REMOVED')),
  last_read_at INTEGER NULL,
  joined_at INTEGER NOT NULL,
  PRIMARY KEY(room_id, world_user_id)
);
CREATE INDEX IF NOT EXISTS chat_room_members_user ON chat_room_members(world_user_id, status);

CREATE TABLE IF NOT EXISTS chat_room_messages (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES chat_rooms(id) ON DELETE CASCADE,
  author_world_user_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'VISIBLE' CHECK(status IN ('VISIBLE','DELETED')),
  created_at INTEGER NOT NULL,
  deleted_at INTEGER NULL
);
CREATE INDEX IF NOT EXISTS chat_room_messages_room ON chat_room_messages(room_id, created_at);

CREATE TABLE IF NOT EXISTS mysteries (
  id TEXT PRIMARY KEY,
  owner_world_user_id TEXT NOT NULL UNIQUE REFERENCES world_users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'PUBLIC' CHECK(visibility IN ('PUBLIC','FOLLOWERS','FRIENDS','MEMBERS')),
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','CLOSED')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS mystery_members (
  mystery_id TEXT NOT NULL REFERENCES mysteries(id) ON DELETE CASCADE,
  world_user_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'MEMBER',
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','REMOVED')),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY(mystery_id, world_user_id)
);

CREATE TABLE IF NOT EXISTS mystery_groups (
  id TEXT PRIMARY KEY,
  mystery_id TEXT NOT NULL REFERENCES mysteries(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'MEMBERS' CHECK(visibility IN ('PUBLIC','FOLLOWERS','FRIENDS','MEMBERS')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS mystery_groups_mystery ON mystery_groups(mystery_id, created_at);

CREATE TABLE IF NOT EXISTS mystery_group_members (
  group_id TEXT NOT NULL REFERENCES mystery_groups(id) ON DELETE CASCADE,
  world_user_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  PRIMARY KEY(group_id, world_user_id)
);

CREATE TABLE IF NOT EXISTS mystery_group_posts (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES mystery_groups(id) ON DELETE CASCADE,
  author_world_user_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'VISIBLE' CHECK(status IN ('VISIBLE','HIDDEN','DELETED')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS mystery_group_posts_group ON mystery_group_posts(group_id, created_at);

CREATE TABLE IF NOT EXISTS mystery_activities (
  id TEXT PRIMARY KEY,
  mystery_id TEXT NOT NULL REFERENCES mysteries(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  capacity INTEGER NULL,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','OPEN','CLOSED','CANCELLED')),
  start_at INTEGER NULL,
  end_at INTEGER NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS mystery_activities_mystery ON mystery_activities(mystery_id, start_at);

CREATE TABLE IF NOT EXISTS mystery_activity_signups (
  activity_id TEXT NOT NULL REFERENCES mystery_activities(id) ON DELETE CASCADE,
  world_user_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','CANCELLED')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(activity_id, world_user_id)
);

CREATE TABLE IF NOT EXISTS sensitive_rules (
  id TEXT PRIMARY KEY,
  pattern TEXT NOT NULL,
  normalized_pattern TEXT NOT NULL,
  action TEXT NOT NULL DEFAULT 'MASK' CHECK(action IN ('BLOCK','MASK')),
  replacement TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sensitive_rules_enabled ON sensitive_rules(enabled);

CREATE TABLE IF NOT EXISTS sensitive_hits (
  id TEXT PRIMARY KEY,
  rule_id TEXT NULL REFERENCES sensitive_rules(id) ON DELETE SET NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  author_world_user_id TEXT NULL REFERENCES world_users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sensitive_hits_target ON sensitive_hits(target_type, target_id);

CREATE TABLE IF NOT EXISTS footprints (
  id TEXT PRIMARY KEY,
  visitor_world_user_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  message TEXT NOT NULL DEFAULT '',
  day_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','HIDDEN','DELETED')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(visitor_world_user_id, day_key)
);

CREATE TABLE IF NOT EXISTS rss_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rss_tokens (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  token_hint TEXT NOT NULL,
  world_user_id TEXT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  feed_type TEXT NOT NULL CHECK(feed_type IN ('WORLD','BLOG','ALBUM','MYSTERY')),
  feed_id TEXT NULL,
  scope TEXT NOT NULL CHECK(scope IN ('OWNER','FOLLOWERS','FRIENDS','MYSTERY')),
  label TEXT NOT NULL DEFAULT '',
  expires_at INTEGER NULL,
  last_access_at INTEGER NULL,
  revoked_at INTEGER NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rss_tokens_scope ON rss_tokens(scope, feed_type, feed_id);

CREATE TABLE IF NOT EXISTS rss_subscriptions (
  id TEXT PRIMARY KEY,
  owner_world_user_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  feed_url_ciphertext BLOB NOT NULL,
  feed_url_hash TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL DEFAULT '',
  site_url TEXT NOT NULL DEFAULT '',
  folder TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  fetch_interval_minutes INTEGER NOT NULL DEFAULT 30,
  etag TEXT NULL,
  last_modified TEXT NULL,
  last_fetch_at INTEGER NULL,
  next_fetch_at INTEGER NULL,
  last_status TEXT NOT NULL DEFAULT 'PENDING',
  last_error TEXT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rss_subscriptions_owner ON rss_subscriptions(owner_world_user_id, enabled);

CREATE TABLE IF NOT EXISTS rss_subscription_items (
  id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL REFERENCES rss_subscriptions(id) ON DELETE CASCADE,
  guid TEXT NOT NULL DEFAULT '',
  guid_hash TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  content_html TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  encoding TEXT NULL,
  encoding_repaired INTEGER NOT NULL DEFAULT 0,
  text_status TEXT NOT NULL DEFAULT 'OK',
  published_at INTEGER NULL,
  fetched_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'VISIBLE' CHECK(status IN ('VISIBLE','DELETED')),
  UNIQUE(subscription_id, guid_hash)
);
CREATE INDEX IF NOT EXISTS rss_items_subscription ON rss_subscription_items(subscription_id, published_at);

CREATE TABLE IF NOT EXISTS rss_media (
  id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL REFERENCES rss_subscriptions(id) ON DELETE CASCADE,
  item_guid_hash TEXT NULL,
  source_url_hash TEXT NOT NULL,
  local_path TEXT NULL,
  mime TEXT NOT NULL,
  width INTEGER NULL,
  height INTEGER NULL,
  bytes INTEGER NULL,
  status TEXT NOT NULL DEFAULT 'READY' CHECK(status IN ('READY','FAILED','DELETED')),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rss_media_subscription ON rss_media(subscription_id, created_at);

CREATE TABLE IF NOT EXISTS rss_read_state (
  world_user_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  feed_key TEXT NOT NULL,
  item_guid TEXT NOT NULL,
  read_at INTEGER NULL,
  starred_at INTEGER NULL,
  PRIMARY KEY(world_user_id, feed_key, item_guid)
);

CREATE TABLE IF NOT EXISTS world_point_accounts (
  world_user_id TEXT PRIMARY KEY REFERENCES world_users(id) ON DELETE CASCADE,
  balance INTEGER NOT NULL DEFAULT 0 CHECK(balance >= 0),
  lifetime_earned INTEGER NOT NULL DEFAULT 0,
  lifetime_spent INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','FROZEN')),
  leaderboard_visible INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS world_point_ledger (
  id TEXT PRIMARY KEY,
  world_user_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  delta INTEGER NOT NULL,
  balance_after INTEGER NOT NULL CHECK(balance_after >= 0),
  reason TEXT NOT NULL,
  ref_type TEXT NULL,
  ref_id TEXT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  operator_world_user_id TEXT NULL REFERENCES world_users(id) ON DELETE SET NULL,
  note TEXT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS world_point_ledger_user ON world_point_ledger(world_user_id, created_at);

CREATE TABLE IF NOT EXISTS world_point_rules (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL UNIQUE,
  points INTEGER NOT NULL,
  daily_limit INTEGER NULL,
  per_ref_limit INTEGER NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  config_json TEXT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS world_point_rewards (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  cost INTEGER NOT NULL CHECK(cost > 0),
  stock INTEGER NOT NULL DEFAULT -1,
  per_user_limit INTEGER NULL,
  reward_type TEXT NOT NULL CHECK(reward_type IN ('BADGE','TITLE','CUSTOM')),
  fulfillment_mode TEXT NOT NULL DEFAULT 'AUTO' CHECK(fulfillment_mode IN ('AUTO','OWNER')),
  grant_payload TEXT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','PAUSED','ENDED')),
  starts_at INTEGER NULL,
  ends_at INTEGER NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS world_point_redemptions (
  id TEXT PRIMARY KEY,
  reward_id TEXT NOT NULL REFERENCES world_point_rewards(id) ON DELETE CASCADE,
  world_user_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  cost INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'REDEEMED' CHECK(status IN ('REDEEMED','FULFILLED','CANCELLED')),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  fulfilled_at INTEGER NULL,
  cancelled_at INTEGER NULL
);
CREATE INDEX IF NOT EXISTS world_point_redemptions_user ON world_point_redemptions(world_user_id, created_at);

CREATE TABLE IF NOT EXISTS world_user_badges (
  id TEXT PRIMARY KEY,
  world_user_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('BADGE','TITLE')),
  label TEXT NOT NULL,
  source_reward_id TEXT NULL REFERENCES world_point_rewards(id) ON DELETE SET NULL,
  granted_at INTEGER NOT NULL,
  expires_at INTEGER NULL
);
CREATE INDEX IF NOT EXISTS world_user_badges_user ON world_user_badges(world_user_id, granted_at);

CREATE TABLE IF NOT EXISTS point_payment_config (
  id INTEGER PRIMARY KEY CHECK(id=1),
  provider TEXT NOT NULL DEFAULT 'ALIPAY_F2F',
  enabled INTEGER NOT NULL DEFAULT 0,
  app_id TEXT NULL,
  private_key_ref TEXT NULL,
  alipay_public_key TEXT NULL,
  gateway TEXT NOT NULL DEFAULT 'https://openapi.alipay.com/gateway.do',
  key_suffix TEXT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS point_purchase_packages (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  price_cents INTEGER NOT NULL CHECK(price_cents > 0),
  points INTEGER NOT NULL CHECK(points > 0),
  bonus_points INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  daily_limit INTEGER NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS point_purchase_orders (
  id TEXT PRIMARY KEY,
  out_trade_no TEXT NOT NULL UNIQUE,
  world_user_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  package_id TEXT NULL REFERENCES point_purchase_packages(id) ON DELETE SET NULL,
  package_snapshot_json TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  points INTEGER NOT NULL,
  bonus_points INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'CREATED',
  qr_code TEXT NULL,
  alipay_trade_no TEXT NULL,
  expires_at INTEGER NOT NULL,
  last_query_at INTEGER NULL,
  query_count INTEGER NOT NULL DEFAULT 0,
  paid_at INTEGER NULL,
  credited_at INTEGER NULL,
  failure_code TEXT NULL,
  failure_message TEXT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS point_orders_user ON point_purchase_orders(world_user_id, created_at);
CREATE INDEX IF NOT EXISTS point_orders_status ON point_purchase_orders(status, expires_at);

CREATE TABLE IF NOT EXISTS point_payment_events (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES point_purchase_orders(id) ON DELETE CASCADE,
  event TEXT NOT NULL,
  alipay_status TEXT NULL,
  code TEXT NULL,
  message TEXT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS point_payment_events_order ON point_payment_events(order_id, created_at);

CREATE TABLE IF NOT EXISTS bot_search_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  enabled INTEGER NOT NULL DEFAULT 0,
  level TEXT NOT NULL DEFAULT 'META' CHECK(level IN ('META','FULLTEXT')),
  include_blog INTEGER NOT NULL DEFAULT 1,
  include_album INTEGER NOT NULL DEFAULT 1,
  include_mystery INTEGER NOT NULL DEFAULT 1,
  index_version INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS search_docs (
  world_id TEXT NOT NULL,
  world_name TEXT NOT NULL DEFAULT '',
  doc_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  visibility TEXT NOT NULL DEFAULT 'PUBLIC',
  status TEXT NOT NULL DEFAULT 'PUBLISHED',
  index_version INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(world_id, doc_id)
);

CREATE TABLE IF NOT EXISTS search_terms (
  token_hash TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  field TEXT NOT NULL,
  tf INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(token_hash, doc_id, field)
);

CREATE TABLE IF NOT EXISTS search_index_heads (
  token_hash TEXT PRIMARY KEY,
  bucket_count INTEGER NOT NULL,
  posting_count INTEGER NOT NULL,
  truncated INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL,
  signature TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS search_index_shards (
  shard_key TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL,
  bucket INTEGER NOT NULL,
  postings BLOB NOT NULL,
  posting_count INTEGER NOT NULL,
  truncated INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL,
  signature TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS search_doc_index (
  doc_hash TEXT PRIMARY KEY,
  world_id TEXT NOT NULL,
  world_name TEXT NOT NULL DEFAULT '',
  doc_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  summary TEXT NULL,
  tags TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL,
  signature TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS display_rules (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS snapshot_store (
  world_id_hash TEXT PRIMARY KEY,
  publisher_key TEXT NOT NULL,
  seq INTEGER NOT NULL,
  state_hash TEXT NOT NULL,
  index_payload BLOB NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS dht_routing (
  peer_id TEXT PRIMARY KEY,
  endpoint TEXT NOT NULL,
  public_key TEXT NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS catalog_root (
  version INTEGER PRIMARY KEY,
  shard_keys TEXT NOT NULL,
  root_hash TEXT NOT NULL,
  signature TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS catalog_shards (
  shard_key TEXT NOT NULL,
  world_id_hash TEXT NOT NULL,
  manifest_hash TEXT NOT NULL,
  region TEXT NULL,
  tags TEXT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(shard_key, world_id_hash)
);

CREATE TABLE IF NOT EXISTS provider_records (
  world_id_hash TEXT PRIMARY KEY,
  manifest_hash TEXT NOT NULL,
  seq INTEGER NOT NULL,
  providers TEXT NOT NULL,
  signature TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS blog_index (
  world_id_hash TEXT NOT NULL,
  post_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  published_at INTEGER NULL,
  status TEXT NOT NULL DEFAULT 'PUBLISHED',
  endpoint TEXT NOT NULL,
  signature TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY(world_id_hash, post_id)
);

CREATE TABLE IF NOT EXISTS album_index (
  world_id_hash TEXT NOT NULL,
  album_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  item_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'OPEN',
  endpoint TEXT NOT NULL,
  signature TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY(world_id_hash, album_id)
);

CREATE TABLE IF NOT EXISTS live_index (
  world_id_hash TEXT NOT NULL,
  live_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'LIVE',
  started_at INTEGER NULL,
  endpoint TEXT NOT NULL,
  signature TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY(world_id_hash, live_id)
);

CREATE TABLE IF NOT EXISTS chat_room_index (
  world_id_hash TEXT NOT NULL,
  room_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'MEMBERS',
  status TEXT NOT NULL DEFAULT 'OPEN',
  signature TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY(world_id_hash, room_id)
);

-- Existing live_sessions may be used by the local live page; keep the binding optional.
ALTER TABLE live_sessions ADD COLUMN chat_room_id TEXT NULL;

-- Soft-delete/status columns for existing contents, when absent.
ALTER TABLE contents ADD COLUMN status TEXT NOT NULL DEFAULT 'PUBLISHED';
ALTER TABLE contents ADD COLUMN deleted_at INTEGER NULL;