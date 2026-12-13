CREATE TABLE IF NOT EXISTS aiworkin_imported_articles (
  remote_article_id TEXT PRIMARY KEY,
  content_id TEXT NOT NULL,
  imported_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS aiworkin_imported_content ON aiworkin_imported_articles(content_id);
