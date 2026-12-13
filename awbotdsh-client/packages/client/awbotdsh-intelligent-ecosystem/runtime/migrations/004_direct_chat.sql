-- Local-only 1v1 chat between world users. Content stays in this SQLite database.

CREATE TABLE IF NOT EXISTS world_direct_threads (
  id TEXT PRIMARY KEY,
  user_a_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  user_b_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(user_a_id, user_b_id),
  CHECK(user_a_id <> user_b_id)
);
CREATE INDEX IF NOT EXISTS world_direct_threads_a ON world_direct_threads(user_a_id, updated_at);
CREATE INDEX IF NOT EXISTS world_direct_threads_b ON world_direct_threads(user_b_id, updated_at);

CREATE TABLE IF NOT EXISTS world_direct_messages (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES world_direct_threads(id) ON DELETE CASCADE,
  author_world_user_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'VISIBLE' CHECK(status IN ('VISIBLE','DELETED')),
  created_at INTEGER NOT NULL,
  deleted_at INTEGER NULL
);
CREATE INDEX IF NOT EXISTS world_direct_messages_thread ON world_direct_messages(thread_id, created_at);
