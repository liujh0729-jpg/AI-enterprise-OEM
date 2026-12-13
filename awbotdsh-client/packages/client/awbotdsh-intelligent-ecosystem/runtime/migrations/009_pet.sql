-- 009_pet.sql — AI 灵宠（天生满配，无成长字段）
-- 人设/线程/消息/回合/审批/放行/异步任务/记忆 + 口粮预算账本扩展

CREATE TABLE companion_personas (
  id TEXT PRIMARY KEY,
  world_slot INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'COMPANION' CHECK (role IN ('COMPANION','STEWARD','WATCHER','ENVOY','ARTISAN')),
  species TEXT,
  palette TEXT,
  avatar_file_id TEXT,
  system_prompt TEXT NOT NULL DEFAULT '',
  reply_style TEXT NOT NULL DEFAULT 'WARM' CHECK (reply_style IN ('WARM','COACH','TECH','PLAYFUL')),
  language TEXT CHECK (language IN ('zh-CN','en','vi','ja','ar','fr','es','ru') OR language IS NULL),
  tool_exclusions TEXT,
  risk_overrides TEXT,
  ask_default TEXT NOT NULL DEFAULT 'SESSION' CHECK (ask_default IN ('SESSION','DAY')),
  max_steps INTEGER NOT NULL DEFAULT 12,
  default_slot INTEGER NOT NULL DEFAULT 0,
  born_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE companion_threads (
  id TEXT PRIMARY KEY,
  persona_id TEXT NOT NULL REFERENCES companion_personas(id) ON DELETE CASCADE,
  world_user_id TEXT REFERENCES world_users(id) ON DELETE CASCADE,
  title TEXT,
  last_seq INTEGER NOT NULL DEFAULT 0,
  compacted_through INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (persona_id, world_user_id)
);

CREATE TABLE companion_messages (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES companion_threads(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('USER','ASSISTANT','TOOL','NOTE','CARD')),
  body TEXT NOT NULL DEFAULT '',
  card_json TEXT,
  tool_name TEXT,
  run_id TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (thread_id, seq)
);
CREATE INDEX idx_pet_messages_run ON companion_messages(run_id, seq);

CREATE TABLE companion_runs (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES companion_threads(id) ON DELETE CASCADE,
  persona_id TEXT NOT NULL REFERENCES companion_personas(id) ON DELETE CASCADE,
  requested_by TEXT REFERENCES world_users(id) ON DELETE SET NULL,
  lane TEXT NOT NULL DEFAULT 'GROUND' CHECK (lane IN ('GROUND','SKY','VISIT','MIXED')),
  risk_peak TEXT NOT NULL DEFAULT 'R0' CHECK (risk_peak IN ('R0','R1','R2','R3')),
  steps INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('RUNNING','PENDING_APPROVAL','DONE','FAILED','CANCELLED','QUOTA_STOPPED','CLAWED')),
  error_code TEXT,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  points_charged INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE INDEX idx_pet_runs_thread ON companion_runs(thread_id, started_at DESC);
CREATE INDEX idx_pet_runs_lane ON companion_runs(lane, status, started_at DESC);

CREATE TABLE companion_dispatch (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES companion_runs(id) ON DELETE CASCADE,
  lane TEXT NOT NULL CHECK (lane IN ('SKY','VISIT')),
  endpoint TEXT NOT NULL,
  remote_id TEXT,
  payload_hash TEXT NOT NULL,
  payload_preview TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('QUEUED','RUNNING','DONE','FAILED','EXPIRED','REVOKED')),
  progress INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_poll_at INTEGER,
  cursor TEXT,
  result_json TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_pet_dispatch_poll ON companion_dispatch(state, next_poll_at);
CREATE INDEX idx_pet_dispatch_run ON companion_dispatch(run_id, created_at);

CREATE TABLE companion_approvals (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES companion_runs(id) ON DELETE CASCADE,
  tool_name TEXT NOT NULL,
  risk TEXT NOT NULL CHECK (risk IN ('R0','R1','R2','R3')),
  lane TEXT NOT NULL DEFAULT 'GROUND',
  summary TEXT NOT NULL,
  disclosure TEXT,
  state TEXT NOT NULL CHECK (state IN ('PENDING','APPROVED','DENIED','EXPIRED')),
  decided_by TEXT REFERENCES world_users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_pet_approvals_pending ON companion_approvals(state, expires_at);

CREATE TABLE companion_tool_grants (
  persona_id TEXT NOT NULL REFERENCES companion_personas(id) ON DELETE CASCADE,
  tool_name TEXT NOT NULL,
  risk TEXT NOT NULL CHECK (risk IN ('R1','R2')),
  lane TEXT NOT NULL DEFAULT 'GROUND',
  decision TEXT NOT NULL CHECK (decision IN ('ALLOW_ALWAYS','DENY')),
  scope TEXT NOT NULL DEFAULT 'SESSION' CHECK (scope IN ('SESSION','DAY','PERMANENT')),
  expires_at INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (persona_id, tool_name)
);

CREATE TABLE companion_memory (
  id TEXT PRIMARY KEY,
  persona_id TEXT NOT NULL REFERENCES companion_personas(id) ON DELETE CASCADE,
  world_user_id TEXT REFERENCES world_users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('FACT','PREFERENCE','SUMMARY','TASK','PUBLIC_CARD')),
  body TEXT NOT NULL,
  public_visible INTEGER NOT NULL DEFAULT 0,
  source_thread_id TEXT REFERENCES companion_threads(id) ON DELETE SET NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_pet_memory_lookup ON companion_memory(persona_id, world_user_id, kind, updated_at DESC);

-- 口粮/积分：PET_RUN 扣减与 PET_REFUND / PET_EARN 入账全部走既有账本，保持账实相符
INSERT INTO world_point_rules(id,event_type,points,daily_limit,per_ref_limit,enabled,config_json,updated_at)
VALUES('rule:PET_RUN','PET_RUN',0,NULL,NULL,1,'{"unit":"per_1k_tokens"}',strftime('%s','now') * 1000)
ON CONFLICT(id) DO NOTHING;
INSERT INTO world_point_rules(id,event_type,points,daily_limit,per_ref_limit,enabled,config_json,updated_at)
VALUES('rule:PET_REFUND','PET_REFUND',0,NULL,NULL,1,'{"unit":"per_1k_tokens"}',strftime('%s','now') * 1000)
ON CONFLICT(id) DO NOTHING;
INSERT INTO world_point_rules(id,event_type,points,daily_limit,per_ref_limit,enabled,config_json,updated_at)
VALUES('rule:PET_EARN','PET_EARN',5,NULL,1,1,'{}',strftime('%s','now') * 1000)
ON CONFLICT(id) DO NOTHING;
