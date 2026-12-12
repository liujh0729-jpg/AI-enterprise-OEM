-- AI客服防中转：入口证据 / 令牌绑定 / 三级预算 / 域外硬拦 / 取证
-- 账号级设置新增防中转开关与预算（默认开启 STANDARD，预算 0＝不限，由站主自设）
ALTER TABLE `service_desk_settings`
    ADD COLUMN `guard_anti_proxy` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `guard_level` VARCHAR(16) NOT NULL DEFAULT 'STANDARD',
    ADD COLUMN `guard_daily_turn_limit` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `guard_visitor_daily_turn_limit` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `guard_max_turn_per_conversation` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `guard_block_off_topic` BOOLEAN NOT NULL DEFAULT true;

-- 访客令牌绑定来源（不存完整 IP，只存 /24 段）
ALTER TABLE `service_desk_visitors`
    ADD COLUMN `bound_origin` VARCHAR(200) NOT NULL DEFAULT '',
    ADD COLUMN `bound_ua_hash` VARCHAR(64) NOT NULL DEFAULT '',
    ADD COLUMN `bound_ip_range` VARCHAR(40) NOT NULL DEFAULT '',
    ADD COLUMN `token_expires_at` DATETIME(3) NULL;

-- 命中取证：只存类别与特征摘要，不存访客原文
CREATE TABLE `service_desk_guard_hits` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `owner_user_id` VARCHAR(64) NOT NULL,
    `site_id` INTEGER NOT NULL DEFAULT 0,
    `visitor_id` INTEGER NOT NULL DEFAULT 0,
    `conversation_id` INTEGER NOT NULL DEFAULT 0,
    `category` VARCHAR(32) NOT NULL,
    `detail` VARCHAR(500) NOT NULL DEFAULT '',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `service_desk_guard_hits_site_id_created_at_idx`(`site_id`, `created_at`),
    INDEX `service_desk_guard_hits_owner_user_id_category_created_at_idx`(`owner_user_id`, `category`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 预算计数：按日累计、原子累加；site_id=0 且 visitor_id=0 且 conversation_id=0 的行是账号维
CREATE TABLE `service_desk_guard_usage` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `owner_user_id` VARCHAR(64) NOT NULL,
    `site_id` INTEGER NOT NULL DEFAULT 0,
    `visitor_id` INTEGER NOT NULL DEFAULT 0,
    `conversation_id` INTEGER NOT NULL DEFAULT 0,
    `day` VARCHAR(10) NOT NULL,
    `ai_turns` INTEGER NOT NULL DEFAULT 0,
    `blocked_hits` INTEGER NOT NULL DEFAULT 0,
    `tokens_in` BIGINT NOT NULL DEFAULT 0,
    `tokens_out` BIGINT NOT NULL DEFAULT 0,
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `service_desk_guard_usage_owner_user_id_day_idx`(`owner_user_id`, `day`),
    UNIQUE INDEX `service_desk_guard_usage_scope_day_key`(`site_id`, `visitor_id`, `conversation_id`, `day`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
