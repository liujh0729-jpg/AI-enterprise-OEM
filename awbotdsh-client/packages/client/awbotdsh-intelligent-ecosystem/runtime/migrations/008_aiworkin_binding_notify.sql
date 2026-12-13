ALTER TABLE world_users ADD COLUMN aiworkin_user_id TEXT NULL;
ALTER TABLE world_users ADD COLUMN aiworkin_bound_at INTEGER NULL;
CREATE INDEX IF NOT EXISTS world_users_aiworkin_id ON world_users(aiworkin_user_id);