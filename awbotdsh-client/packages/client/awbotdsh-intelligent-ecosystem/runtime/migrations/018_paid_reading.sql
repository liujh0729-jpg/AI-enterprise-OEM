-- 付费阅读与付费下载（灵晶结算）：
-- 内容可设阅读价，附件可设下载价；购买后按内容/文件记录解锁，并给作者入账。
ALTER TABLE contents ADD COLUMN read_price INTEGER NOT NULL DEFAULT 0;
ALTER TABLE files ADD COLUMN download_price INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS world_content_unlocks (
  content_id TEXT NOT NULL REFERENCES contents(id) ON DELETE CASCADE,
  world_user_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  price INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(content_id, world_user_id)
);

CREATE TABLE IF NOT EXISTS world_file_unlocks (
  file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  world_user_id TEXT NOT NULL REFERENCES world_users(id) ON DELETE CASCADE,
  price INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(file_id, world_user_id)
);
