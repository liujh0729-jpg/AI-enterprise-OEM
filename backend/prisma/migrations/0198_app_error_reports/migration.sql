-- AWBotDSH 客户端报错上报：出错时自动提交，平台管理后台「问题反馈」与建议合并查看
CREATE TABLE `app_error_reports` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `user_id` VARCHAR(64) NOT NULL,
    `username` VARCHAR(64) NOT NULL DEFAULT '',
    `module` VARCHAR(80) NOT NULL,
    `content` TEXT NOT NULL,
    `client_request_id` VARCHAR(64) NULL,
    `client_version` VARCHAR(64) NOT NULL DEFAULT '',
    `platform` VARCHAR(64) NOT NULL DEFAULT '',
    `stack` TEXT NOT NULL,
    `detail` TEXT NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `app_error_reports_user_id_client_request_id_key`(`user_id`, `client_request_id`),
    INDEX `app_error_reports_created_at_idx`(`created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
