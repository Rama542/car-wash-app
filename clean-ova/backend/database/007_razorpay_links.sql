-- Razorpay Payment Link id (plink_...) for each payment. Idempotent.
SET @sql = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE payments ADD COLUMN provider_order_id VARCHAR(128) NULL AFTER merchant_transaction_id', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payments' AND COLUMN_NAME = 'provider_order_id');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;

SET @sql = (SELECT IF(COUNT(*) = 0, 'CREATE INDEX idx_payments_provider_order ON payments(provider, provider_order_id)', 'SELECT 1') FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payments' AND INDEX_NAME = 'idx_payments_provider_order');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;
