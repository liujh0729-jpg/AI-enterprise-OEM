-- 平台代理商：服务商备案 PLATFORM_AGENT 通过后开通档案；代理商↔企业授权与切换审计。
CREATE TABLE `agent_profiles` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `user_id` VARCHAR(64) NOT NULL,
    `agent_no` VARCHAR(24) NOT NULL,
    `province` VARCHAR(48) NOT NULL DEFAULT '',
    `city` VARCHAR(48) NOT NULL DEFAULT '',
    `service_regions` JSON NOT NULL,
    `commission_percent` DECIMAL(8, 2) NOT NULL DEFAULT -1,
    `open_bonus_points` DECIMAL(18, 4) NOT NULL DEFAULT -1,
    `status` VARCHAR(16) NOT NULL DEFAULT 'ACTIVE',
    `remark` VARCHAR(300) NOT NULL DEFAULT '',
    `created_by` VARCHAR(64) NOT NULL DEFAULT '',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    UNIQUE INDEX `agent_profiles_user_id_key`(`user_id`),
    UNIQUE INDEX `agent_profiles_agent_no_key`(`agent_no`),
    INDEX `agent_profiles_province_city_status_idx`(`province`, `city`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `agent_enterprise_links` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `agent_user_id` VARCHAR(64) NOT NULL,
    `enterprise_user_id` VARCHAR(64) NOT NULL,
    `relation` VARCHAR(12) NOT NULL DEFAULT 'AUTHORIZED',
    `switch_allowed` BOOLEAN NOT NULL DEFAULT true,
    `switch_disabled_by` VARCHAR(64) NOT NULL DEFAULT '',
    `switch_disabled_at` DATETIME(3) NULL,
    `status` VARCHAR(16) NOT NULL DEFAULT 'ACTIVE',
    `created_by` VARCHAR(64) NOT NULL DEFAULT '',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    UNIQUE INDEX `agent_enterprise_links_agent_user_id_enterprise_user_id_key`(`agent_user_id`, `enterprise_user_id`),
    INDEX `agent_enterprise_links_enterprise_user_id_status_idx`(`enterprise_user_id`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `agent_switch_logs` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `agent_user_id` VARCHAR(64) NOT NULL,
    `target_user_id` VARCHAR(64) NOT NULL,
    `token_jti` VARCHAR(64) NOT NULL,
    `ip` VARCHAR(64) NOT NULL DEFAULT '',
    `user_agent` VARCHAR(255) NOT NULL DEFAULT '',
    `started_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `expires_at` DATETIME(3) NOT NULL,
    `ended_at` DATETIME(3) NULL,
    `end_reason` VARCHAR(32) NOT NULL DEFAULT '',
    UNIQUE INDEX `agent_switch_logs_token_jti_key`(`token_jti`),
    INDEX `agent_switch_logs_agent_user_id_started_at_idx`(`agent_user_id`, `started_at`),
    INDEX `agent_switch_logs_target_user_id_started_at_idx`(`target_user_id`, `started_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
