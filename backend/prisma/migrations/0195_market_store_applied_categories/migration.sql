-- 入驻申请的经营类目（审核展示与缴保证金依据）
ALTER TABLE `service_market_stores`
    ADD COLUMN `applied_category_ids` JSON NOT NULL DEFAULT ('[]');
