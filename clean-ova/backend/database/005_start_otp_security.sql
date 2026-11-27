SET @sql = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE bookings ADD COLUMN otp_failed_attempts SMALLINT UNSIGNED NOT NULL DEFAULT 0 AFTER otp_verified_at', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'otp_failed_attempts');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;

SET @sql = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE bookings ADD COLUMN otp_locked_until DATETIME NULL AFTER otp_failed_attempts', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'otp_locked_until');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;
