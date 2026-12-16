-- 服务市集扩展：入驻审核、实物交付、核销码、售后类型、商城分类。
ALTER TABLE `service_market_stores`
    ADD COLUMN `is_official` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `shipping_excluded_regions` JSON NOT NULL DEFAULT ('[]');

-- 存量店铺视为审核通过，不打断在售
UPDATE `service_market_stores` SET `status` = 'ACTIVE' WHERE `status` = 'PENDING';

ALTER TABLE `service_market_orders`
    ADD COLUMN `receiver_name` VARCHAR(64) NOT NULL DEFAULT '',
    ADD COLUMN `receiver_phone` VARCHAR(32) NOT NULL DEFAULT '',
    ADD COLUMN `receiver_province` VARCHAR(48) NOT NULL DEFAULT '',
    ADD COLUMN `receiver_city` VARCHAR(48) NOT NULL DEFAULT '',
    ADD COLUMN `receiver_district` VARCHAR(48) NOT NULL DEFAULT '',
    ADD COLUMN `receiver_address` VARCHAR(300) NOT NULL DEFAULT '',
    ADD COLUMN `auto_receive_at` DATETIME(3) NULL;

ALTER TABLE `service_market_after_sales`
    ADD COLUMN `refund_quantity` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `return_company` VARCHAR(64) NOT NULL DEFAULT '',
    ADD COLUMN `return_tracking_no` VARCHAR(64) NOT NULL DEFAULT '',
    ADD COLUMN `return_status` VARCHAR(16) NOT NULL DEFAULT 'NONE',
    ADD COLUMN `return_received_at` DATETIME(3) NULL;

CREATE TABLE `service_market_buyer_addresses` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `user_id` VARCHAR(64) NOT NULL,
    `receiver_name` VARCHAR(64) NOT NULL,
    `phone` VARCHAR(32) NOT NULL,
    `province` VARCHAR(48) NOT NULL DEFAULT '',
    `city` VARCHAR(48) NOT NULL DEFAULT '',
    `district` VARCHAR(48) NOT NULL DEFAULT '',
    `detail` VARCHAR(300) NOT NULL,
    `is_default` BOOLEAN NOT NULL DEFAULT false,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    INDEX `service_market_buyer_addresses_user_id_is_default_idx`(`user_id`, `is_default`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `service_market_shipments` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `order_id` INTEGER NOT NULL,
    `provider_user_id` VARCHAR(64) NOT NULL,
    `kind` VARCHAR(16) NOT NULL DEFAULT 'DELIVER',
    `express_company` VARCHAR(64) NOT NULL DEFAULT '',
    `tracking_no` VARCHAR(64) NOT NULL DEFAULT '',
    `status` VARCHAR(16) NOT NULL DEFAULT 'SHIPPED',
    `note` VARCHAR(300) NOT NULL DEFAULT '',
    `shipped_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `received_at` DATETIME(3) NULL,
    `created_by` VARCHAR(64) NOT NULL DEFAULT '',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX `service_market_shipments_order_id_kind_idx`(`order_id`, `kind`),
    INDEX `service_market_shipments_provider_user_id_status_idx`(`provider_user_id`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `service_market_verification_codes` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `order_id` INTEGER NOT NULL,
    `order_item_id` INTEGER NOT NULL,
    `buyer_user_id` VARCHAR(64) NOT NULL,
    `provider_user_id` VARCHAR(64) NOT NULL,
    `code_hash` VARCHAR(64) NOT NULL,
    `code_masked` VARCHAR(16) NOT NULL DEFAULT '',
    `status` VARCHAR(16) NOT NULL DEFAULT 'WAITING',
    `expires_at` DATETIME(3) NOT NULL,
    `verified_by` VARCHAR(64) NOT NULL DEFAULT '',
    `verified_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `service_market_verification_codes_order_item_id_key`(`order_item_id`),
    UNIQUE INDEX `service_market_verification_codes_code_hash_key`(`code_hash`),
    INDEX `service_market_verification_codes_buyer_user_id_status_idx`(`buyer_user_id`, `status`),
    INDEX `service_market_verification_codes_provider_user_id_status_idx`(`provider_user_id`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `service_market_categories` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `parent_id` INTEGER NOT NULL DEFAULT 0,
    `name` VARCHAR(64) NOT NULL,
    `icon` VARCHAR(200) NOT NULL DEFAULT '',
    `sort_order` INTEGER NOT NULL DEFAULT 0,
    `enabled` BOOLEAN NOT NULL DEFAULT true,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    UNIQUE INDEX `service_market_categories_parent_id_name_key`(`parent_id`, `name`),
    INDEX `service_market_categories_enabled_sort_order_idx`(`enabled`, `sort_order`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `service_market_product_categories` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `product_id` INTEGER NOT NULL,
    `category_id` INTEGER NOT NULL,
    UNIQUE INDEX `service_market_product_categories_product_id_category_id_key`(`product_id`, `category_id`),
    INDEX `service_market_product_categories_category_id_idx`(`category_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
