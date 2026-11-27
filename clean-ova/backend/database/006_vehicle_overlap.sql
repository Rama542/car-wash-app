CREATE TABLE IF NOT EXISTS vehicle_slot_locks (
  vehicle_key VARCHAR(64) NOT NULL PRIMARY KEY,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @sql = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE bookings ADD COLUMN starts_at DATETIME NULL AFTER time_slot', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'starts_at');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;

SET @sql = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE bookings ADD COLUMN ends_at DATETIME NULL AFTER starts_at', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'ends_at');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;

UPDATE bookings
SET starts_at = DATE_ADD(booking_date, INTERVAL TIME_TO_SEC(CASE WHEN time_slot REGEXP '^[0-9]{2}:[0-9]{2}$' THEN time_slot ELSE '09:00' END) SECOND),
    ends_at = DATE_ADD(DATE_ADD(booking_date, INTERVAL TIME_TO_SEC(CASE WHEN time_slot REGEXP '^[0-9]{2}:[0-9]{2}$' THEN time_slot ELSE '09:00' END) SECOND), INTERVAL 30 MINUTE)
WHERE starts_at IS NULL OR ends_at IS NULL;

ALTER TABLE bookings MODIFY starts_at DATETIME NOT NULL, MODIFY ends_at DATETIME NOT NULL;

SET @sql = (SELECT IF(COUNT(*) = 0, 'CREATE INDEX idx_vehicle_interval ON bookings(registration_plate, starts_at, ends_at)', 'SELECT 1') FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND INDEX_NAME = 'idx_vehicle_interval');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;
