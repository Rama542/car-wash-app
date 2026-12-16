-- Customers sign in with Google, so the number the washer calls is entered per booking. Idempotent (MySQL 8).
SET @sql = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE bookings ADD COLUMN contact_phone VARCHAR(20) NULL AFTER address', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'contact_phone');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;
