-- 011: indexes for hot queries found in the controllers. Idempotent: safe to run more than once.
-- MySQL 8.0. Run: mysql clean_ova_db < database/011_indexes.sql
-- On a big live table, InnoDB adds these online (ALGORITHM=INPLACE, LOCK=NONE).

-- Vehicle overlap guard (services/vehicleBookingGuard.js) filters on the normalised plate:
--   WHERE UPPER(REPLACE(REPLACE(registration_plate,' ',''),'-',''))=? AND starts_at<? AND ends_at>?
-- No index can serve that expression with a bound parameter (checked with EXPLAIN on 8.0.46:
-- a functional index is ignored), so it full-scans bookings inside the booking transaction
-- with FOR UPDATE. This adds a VIRTUAL generated column (no storage, instant) plus an index.
-- The query must then use `b.plate_compact=?` instead of the expression to benefit.
SET @sql = (SELECT IF(COUNT(*) = 0,
  'ALTER TABLE bookings ADD COLUMN plate_compact VARCHAR(32) GENERATED ALWAYS AS (UPPER(REPLACE(REPLACE(registration_plate, '' '', ''''), ''-'', ''''))) VIRTUAL',
  'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'plate_compact');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
SET @sql = (SELECT IF(COUNT(*) = 0, 'CREATE INDEX idx_bookings_plate_compact ON bookings (plate_compact, starts_at)', 'SELECT 1')
  FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND INDEX_NAME = 'idx_bookings_plate_compact');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Legacy Razorpay order verify: WHERE razorpay_order_id=? (bookingController.verifyPayment).
SET @sql = (SELECT IF(COUNT(*) = 0, 'CREATE INDEX idx_bookings_razorpay_order ON bookings (razorpay_order_id)', 'SELECT 1')
  FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND INDEX_NAME = 'idx_bookings_razorpay_order');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- First-booking coupon check: WHERE user_id=? AND payment_status='paid'.
SET @sql = (SELECT IF(COUNT(*) = 0, 'CREATE INDEX idx_bookings_user_payment ON bookings (user_id, payment_status)', 'SELECT 1')
  FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND INDEX_NAME = 'idx_bookings_user_payment');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Reconciler: WHERE payment_status IN ('CREATED','PENDING','VERIFYING') ORDER BY created_at LIMIT n.
SET @sql = (SELECT IF(COUNT(*) = 0, 'CREATE INDEX idx_payments_status_created ON payments (payment_status, created_at)', 'SELECT 1')
  FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payments' AND INDEX_NAME = 'idx_payments_status_created');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Admin payment lists and CSV export: ORDER BY p.created_at DESC LIMIT 250/5000.
SET @sql = (SELECT IF(COUNT(*) = 0, 'CREATE INDEX idx_payments_created ON payments (created_at)', 'SELECT 1')
  FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payments' AND INDEX_NAME = 'idx_payments_created');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Admin reconciliation list: ORDER BY reconciled_at DESC LIMIT 250.
SET @sql = (SELECT IF(COUNT(*) = 0, 'CREATE INDEX idx_reconciliation_time ON payment_reconciliation (reconciled_at)', 'SELECT 1')
  FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payment_reconciliation' AND INDEX_NAME = 'idx_reconciliation_time');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Refund totals on the admin summary: WHERE refund_status IN (...).
SET @sql = (SELECT IF(COUNT(*) = 0, 'CREATE INDEX idx_refunds_status ON refunds (refund_status)', 'SELECT 1')
  FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'refunds' AND INDEX_NAME = 'idx_refunds_status');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
