ALTER TABLE private_channels ADD COLUMN channel_key TEXT NOT NULL DEFAULT '';
ALTER TABLE private_channel_subscriptions ADD COLUMN channel_key TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS channel_guest_keys (
  id INTEGER PRIMARY KEY CHECK(id=1),
  public_key TEXT NOT NULL,
  private_key TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
