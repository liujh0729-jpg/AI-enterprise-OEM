ALTER TABLE live_sessions ADD COLUMN title TEXT NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS live_viewers (
  peer_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS live_viewers_session ON live_viewers(session_id);
CREATE TABLE IF NOT EXISTS live_signals (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  sender_peer_id TEXT NOT NULL,
  recipient_peer_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('offer','answer','ice','leave')),
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS live_signals_inbox ON live_signals(session_id,recipient_peer_id,seq);
