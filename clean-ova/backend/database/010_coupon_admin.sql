-- Owner-console coupon management: internal note, campaign name, bulk batch id and creator. Idempotent (MySQL 8).
SET @sql = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE coupons ADD COLUMN internal_note VARCHAR(255) NULL AFTER valid_until', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'coupons' AND COLUMN_NAME = 'internal_note');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;

SET @sql = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE coupons ADD COLUMN campaign VARCHAR(80) NULL AFTER internal_note', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'coupons' AND COLUMN_NAME = 'campaign');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;

SET @sql = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE coupons ADD COLUMN batch_id CHAR(36) NULL AFTER campaign', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'coupons' AND COLUMN_NAME = 'batch_id');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;

SET @sql = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE coupons ADD COLUMN created_by VARCHAR(190) NULL AFTER batch_id', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'coupons' AND COLUMN_NAME = 'created_by');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;

SET @sql = (SELECT IF(COUNT(*) = 0, 'CREATE INDEX idx_coupons_batch ON coupons(batch_id)', 'SELECT 1') FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'coupons' AND INDEX_NAME = 'idx_coupons_batch');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;

SET @sql = (SELECT IF(COUNT(*) = 0, 'CREATE INDEX idx_coupons_created ON coupons(created_at, id)', 'SELECT 1') FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'coupons' AND INDEX_NAME = 'idx_coupons_created');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;

