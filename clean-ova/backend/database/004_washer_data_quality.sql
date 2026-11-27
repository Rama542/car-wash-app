SET @sql = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE staff ADD COLUMN firebase_uid VARCHAR(190) NULL UNIQUE AFTER phone', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'staff' AND COLUMN_NAME = 'firebase_uid');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;

SET @sql = (SELECT IF(COUNT(*) = 0, "ALTER TABLE staff ADD COLUMN approval_status ENUM('pending','approved','suspended','merged') NOT NULL DEFAULT 'approved' AFTER status", 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'staff' AND COLUMN_NAME = 'approval_status');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;

SET @sql = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE staff ADD COLUMN area VARCHAR(100) NULL AFTER approval_status', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'staff' AND COLUMN_NAME = 'area');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;

SET @sql = (SELECT IF(COUNT(*) = 0, "ALTER TABLE staff ADD COLUMN vehicle ENUM('scooter','bike','bicycle') NOT NULL DEFAULT 'bike' AFTER area", 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'staff' AND COLUMN_NAME = 'vehicle');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;

SET @sql = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE staff ADD COLUMN merged_into_staff_id BIGINT UNSIGNED NULL AFTER vehicle', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'staff' AND COLUMN_NAME = 'merged_into_staff_id');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;

SET @sql = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE staff ADD COLUMN merged_at TIMESTAMP NULL AFTER merged_into_staff_id', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'staff' AND COLUMN_NAME = 'merged_at');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;

SET @sql = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE staff ADD CONSTRAINT fk_staff_merged_into FOREIGN KEY (merged_into_staff_id) REFERENCES staff(id)', 'SELECT 1') FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'staff' AND CONSTRAINT_NAME = 'fk_staff_merged_into');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;

SET @sql = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE staff ADD INDEX idx_staff_phone (phone)', 'SELECT 1') FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'staff' AND INDEX_NAME = 'idx_staff_phone');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;

SET @sql = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE staff ADD INDEX idx_staff_approval (approval_status)', 'SELECT 1') FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'staff' AND INDEX_NAME = 'idx_staff_approval');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;

SET @sql = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE bookings ADD COLUMN car_model VARCHAR(120) NULL AFTER car_type', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'car_model');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;

SET @sql = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE bookings ADD COLUMN registration_plate VARCHAR(32) NULL AFTER car_model', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'registration_plate');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;

SET @sql = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE bookings ADD INDEX idx_bookings_staff_status (staff_id,job_status)', 'SELECT 1') FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND INDEX_NAME = 'idx_bookings_staff_status');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;

SET @sql = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE bookings ADD INDEX idx_bookings_user_created (user_id,created_at)', 'SELECT 1') FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND INDEX_NAME = 'idx_bookings_user_created');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;

SET @sql = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE bookings ADD INDEX idx_bookings_status_date (job_status,booking_date)', 'SELECT 1') FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND INDEX_NAME = 'idx_bookings_status_date');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;

SET @sql = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE bookings ADD INDEX idx_bookings_plate (registration_plate)', 'SELECT 1') FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND INDEX_NAME = 'idx_bookings_plate');
PREPARE migration FROM @sql; EXECUTE migration; DEALLOCATE PREPARE migration;

CREATE TABLE IF NOT EXISTS washer_phone_claims (
  phone VARCHAR(32) NOT NULL PRIMARY KEY, staff_id BIGINT UNSIGNED NULL, firebase_uid VARCHAR(190) NULL,
  note VARCHAR(255) NULL, created_by VARCHAR(190) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_washer_claim_uid (firebase_uid),
  CONSTRAINT fk_washer_phone_staff FOREIGN KEY(staff_id) REFERENCES staff(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS staff_merge_audit (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, source_staff_id BIGINT UNSIGNED NOT NULL, target_staff_id BIGINT UNSIGNED NOT NULL,
  bookings_moved INT UNSIGNED NOT NULL DEFAULT 0, phone VARCHAR(32) NULL, note VARCHAR(255) NULL, created_by VARCHAR(190) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_merge_source FOREIGN KEY(source_staff_id) REFERENCES staff(id),
  CONSTRAINT fk_merge_target FOREIGN KEY(target_staff_id) REFERENCES staff(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO washer_phone_claims(phone, staff_id, firebase_uid, note)
SELECT normalized, id, firebase_uid, 'backfilled from staff'
FROM (
  SELECT id, firebase_uid, REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(phone, ' ', ''), '-', ''), '(', ''), ')', ''), '+91', '') AS normalized
  FROM staff WHERE phone IS NOT NULL AND TRIM(phone) <> ''
) candidates
WHERE normalized REGEXP '^[6-9][0-9]{9}$';
