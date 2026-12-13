-- DHT/gossip index layer. Index records only; never content.

CREATE TABLE IF NOT EXISTS dht_records (
  record_key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  public_key TEXT NOT NULL,
  signature TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS dht_records_kind ON dht_records(kind, updated_at);
CREATE INDEX IF NOT EXISTS dht_records_expiry ON dht_records(expires_at);

CREATE TABLE IF NOT EXISTS dht_peers (
  endpoint TEXT PRIMARY KEY,
  public_key TEXT NULL,
  last_seen_at INTEGER NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS dht_peers_expiry ON dht_peers(expires_at);

CREATE TABLE IF NOT EXISTS dht_peer_state (
  world_id TEXT PRIMARY KEY,
  last_seq INTEGER NOT NULL DEFAULT 0,
  endpoint TEXT NULL,
  updated_at INTEGER NOT NULL
);
