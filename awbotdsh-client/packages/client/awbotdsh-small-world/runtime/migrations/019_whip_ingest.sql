-- OBS WHIP ingest: the encoder POSTs an SDP offer here, the world answers it
-- and relays the ICE exchange to browser viewers, so no media is decoded on
-- this host. One row per ingest session; the publish token is stored hashed.
CREATE TABLE IF NOT EXISTS whip_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL,
  offer_sdp TEXT NOT NULL,
  answer_sdp TEXT,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE INDEX IF NOT EXISTS whip_sessions_status ON whip_sessions(status, created_at);
CREATE TABLE IF NOT EXISTS whip_signals (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  sender TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS whip_signals_inbox ON whip_signals(session_id, sender, seq);
