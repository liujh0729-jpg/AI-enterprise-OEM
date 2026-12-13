ALTER TABLE world_users ADD COLUMN aiworkin_display_name TEXT NULL;
ALTER TABLE world_users ADD COLUMN aiworkin_bind_proof TEXT NULL;
ALTER TABLE world_users ADD COLUMN aiworkin_proof_expires_at INTEGER NULL;
-- 旧版直接填写 AIworkin ID 的绑定未经验证，升级后要求用一次性绑定码重新绑定。
UPDATE world_users SET aiworkin_user_id=NULL, aiworkin_bound_at=NULL;
