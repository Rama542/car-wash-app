-- Account deletion (Google Play / App Store requirement). Idempotent (MySQL 8).
-- A deleted customer keeps an empty users row so past bookings and payments (needed for tax records) stay linked.
SET @sql = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE users ADD COLUMN deleted_at DATETIME NULL', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'deleted_at');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;

SET @sql = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE staff ADD COLUMN deleted_at DATETIME NULL', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'staff' AND COLUMN_NAME = 'deleted_at');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;
