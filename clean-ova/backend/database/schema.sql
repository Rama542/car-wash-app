CREATE TABLE IF NOT EXISTS users (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, name VARCHAR(120) NULL, email VARCHAR(190) NULL UNIQUE,
  phone VARCHAR(20) NULL UNIQUE, is_phone_verified BOOLEAN NOT NULL DEFAULT FALSE,
  google_uid VARCHAR(190) NULL UNIQUE, fcm_token TEXT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, INDEX idx_phone (phone)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS staff (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, name VARCHAR(120) NOT NULL, email VARCHAR(190) NOT NULL UNIQUE,
  phone VARCHAR(20) NOT NULL, firebase_uid VARCHAR(190) NULL UNIQUE,
  status ENUM('active','inactive') NOT NULL DEFAULT 'active',
  approval_status ENUM('pending','approved','suspended','merged') NOT NULL DEFAULT 'approved',
  area VARCHAR(100) NULL, vehicle ENUM('scooter','bike','bicycle') NOT NULL DEFAULT 'bike',
  merged_into_staff_id BIGINT UNSIGNED NULL, merged_at TIMESTAMP NULL,
  current_location_lat DECIMAL(10,8) NULL, current_location_lng DECIMAL(11,8) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_staff_status (status), INDEX idx_staff_phone (phone), INDEX idx_staff_approval (approval_status),
  CONSTRAINT fk_staff_merged_into FOREIGN KEY(merged_into_staff_id) REFERENCES staff(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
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
CREATE TABLE IF NOT EXISTS service_areas (
 id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, pincode VARCHAR(10) NOT NULL UNIQUE, area_name VARCHAR(100) NOT NULL,
 is_active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 INDEX idx_service_pincode (pincode,is_active)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS pricing (
 id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, car_type ENUM('hatchback','sedan','suv') NOT NULL,
 service_type ENUM('normal','deep') NOT NULL, price DECIMAL(10,2) NOT NULL,
 updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, UNIQUE KEY uq_car_service(car_type,service_type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS bookings (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, booking_code VARCHAR(20) NOT NULL UNIQUE,
  user_id BIGINT UNSIGNED NOT NULL, staff_id BIGINT UNSIGNED NULL, car_type ENUM('hatchback','sedan','suv') NOT NULL,
  car_model VARCHAR(120) NULL, registration_plate VARCHAR(32) NULL,
  service_type ENUM('normal','deep') NOT NULL, pincode VARCHAR(10) NOT NULL, address TEXT NOT NULL,
 customer_lat DECIMAL(10,8) NULL, customer_lng DECIMAL(11,8) NULL,
  booking_date DATE NOT NULL, time_slot VARCHAR(10) NOT NULL, starts_at DATETIME NOT NULL, ends_at DATETIME NOT NULL, total_amount DECIMAL(10,2) NOT NULL,

 payment_status ENUM('pending','paid','refunded') NOT NULL DEFAULT 'pending',
 booking_state ENUM('reserved','confirmed','cancelled') NOT NULL DEFAULT 'confirmed', payment_hold_until DATETIME NULL,
 job_status ENUM('assigned','in_progress','completed','cancelled') NOT NULL DEFAULT 'assigned', start_otp VARCHAR(10) NULL,
  otp_verified_at TIMESTAMP NULL, otp_failed_attempts SMALLINT UNSIGNED NOT NULL DEFAULT 0, otp_locked_until DATETIME NULL,
  razorpay_order_id VARCHAR(100) NULL, razorpay_payment_id VARCHAR(100) NULL,
 before_photos JSON NULL, after_photos JSON NULL, staff_remarks TEXT NULL,
 created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 CONSTRAINT fk_bookings_user FOREIGN KEY(user_id) REFERENCES users(id), CONSTRAINT fk_bookings_staff FOREIGN KEY(staff_id) REFERENCES staff(id),
  INDEX idx_conflict_check(staff_id,booking_date,time_slot,job_status), INDEX idx_slot_capacity(booking_date,time_slot,pincode),
  INDEX idx_booking_payment_hold(booking_state,payment_hold_until), INDEX idx_bookings_staff_status(staff_id,job_status),
  INDEX idx_bookings_user_created(user_id,created_at), INDEX idx_bookings_status_date(job_status,booking_date),
  INDEX idx_bookings_plate(registration_plate), INDEX idx_vehicle_interval(registration_plate,starts_at,ends_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS vehicle_slot_locks (
  vehicle_key VARCHAR(64) NOT NULL PRIMARY KEY, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS coupons (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, code VARCHAR(64) NOT NULL UNIQUE,
 discount_type ENUM('fixed','percentage') NOT NULL, discount_value_paise BIGINT UNSIGNED NULL,
 discount_percent_bps INT UNSIGNED NULL, max_discount_paise BIGINT UNSIGNED NULL,
 min_order_paise BIGINT UNSIGNED NOT NULL DEFAULT 0, first_booking_only BOOLEAN NOT NULL DEFAULT FALSE,
 usage_limit INT UNSIGNED NULL, per_user_limit INT UNSIGNED NULL, applicable_service_type VARCHAR(32) NULL,
 is_active BOOLEAN NOT NULL DEFAULT TRUE, valid_from DATETIME NULL, valid_until DATETIME NULL,
 created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 CHECK ((discount_type='fixed' AND discount_value_paise IS NOT NULL) OR (discount_type='percentage' AND discount_percent_bps IS NOT NULL)),
 INDEX idx_coupon_active_dates(is_active,valid_from,valid_until)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS payments (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, payment_reference VARCHAR(64) NOT NULL UNIQUE,
 booking_id BIGINT UNSIGNED NOT NULL, user_id BIGINT UNSIGNED NOT NULL, coupon_id BIGINT UNSIGNED NULL,
 provider VARCHAR(64) NOT NULL, merchant_transaction_id VARCHAR(128) NOT NULL UNIQUE,
 bank_transaction_id VARCHAR(128) NULL, upi_transaction_id VARCHAR(128) NULL, rrn VARCHAR(64) NULL,
 idempotency_key VARCHAR(128) NOT NULL, amount_in_paise BIGINT UNSIGNED NOT NULL, service_amount_paise BIGINT UNSIGNED NOT NULL,
 discount_paise BIGINT UNSIGNED NOT NULL DEFAULT 0, additional_charges_paise BIGINT UNSIGNED NOT NULL DEFAULT 0,
 tax_paise BIGINT UNSIGNED NOT NULL DEFAULT 0, bank_charge_paise BIGINT UNSIGNED NOT NULL DEFAULT 0,
 currency CHAR(3) NOT NULL DEFAULT 'INR', payment_method VARCHAR(32) NOT NULL DEFAULT 'upi_intent',
 payment_status VARCHAR(32) NOT NULL DEFAULT 'CREATED', provider_status VARCHAR(128) NULL, failure_reason VARCHAR(255) NULL,
 upi_intent_uri TEXT NULL, expires_at DATETIME NOT NULL, verified_at DATETIME NULL,
 created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 CONSTRAINT fk_payments_booking FOREIGN KEY(booking_id) REFERENCES bookings(id),
 CONSTRAINT fk_payments_user FOREIGN KEY(user_id) REFERENCES users(id),
 CONSTRAINT fk_payments_coupon FOREIGN KEY(coupon_id) REFERENCES coupons(id),
 UNIQUE KEY uq_payments_user_idempotency(user_id,idempotency_key),
 UNIQUE KEY uq_payments_provider_bank_transaction(provider,bank_transaction_id),
 UNIQUE KEY uq_payments_provider_upi_transaction(provider,upi_transaction_id),
 INDEX idx_payments_user_created(user_id,created_at), INDEX idx_payments_status_expiry(payment_status,expires_at),
 INDEX idx_payments_booking(booking_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS payment_attempts (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, payment_id BIGINT UNSIGNED NOT NULL, attempt_reference VARCHAR(64) NOT NULL UNIQUE,
 launch_method VARCHAR(32) NOT NULL DEFAULT 'upi_intent', app_hint VARCHAR(64) NULL, attempt_status VARCHAR(32) NOT NULL DEFAULT 'CREATED',
 return_payload JSON NULL, launched_at DATETIME NULL, completed_at DATETIME NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT fk_payment_attempts_payment FOREIGN KEY(payment_id) REFERENCES payments(id),
 INDEX idx_payment_attempts_payment(payment_id,created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS payment_webhook_events (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, provider VARCHAR(64) NOT NULL, provider_event_id VARCHAR(128) NOT NULL,
 payment_id BIGINT UNSIGNED NULL, signature_valid BOOLEAN NOT NULL DEFAULT FALSE, payload JSON NOT NULL,
 received_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, processed_at DATETIME NULL, processing_error VARCHAR(255) NULL,
 CONSTRAINT fk_payment_webhooks_payment FOREIGN KEY(payment_id) REFERENCES payments(id),
 UNIQUE KEY uq_payment_webhook_event(provider,provider_event_id), INDEX idx_payment_webhook_payment(payment_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS refunds (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, payment_id BIGINT UNSIGNED NOT NULL, refund_reference VARCHAR(64) NOT NULL UNIQUE,
 provider_refund_id VARCHAR(128) NULL, amount_in_paise BIGINT UNSIGNED NOT NULL, refund_status VARCHAR(32) NOT NULL DEFAULT 'REFUND_PENDING',
 reason VARCHAR(255) NOT NULL, requested_by BIGINT UNSIGNED NULL, processed_at DATETIME NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT fk_refunds_payment FOREIGN KEY(payment_id) REFERENCES payments(id),
 CONSTRAINT fk_refunds_requested_by FOREIGN KEY(requested_by) REFERENCES users(id),
 INDEX idx_refunds_payment(payment_id,created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS payment_reconciliation (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, payment_id BIGINT UNSIGNED NOT NULL, provider VARCHAR(64) NOT NULL,
 result_status VARCHAR(32) NOT NULL, provider_status VARCHAR(128) NULL, notes VARCHAR(255) NULL, reconciled_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT fk_reconciliation_payment FOREIGN KEY(payment_id) REFERENCES payments(id),
 INDEX idx_reconciliation_payment(payment_id,reconciled_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS payment_audit_logs (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, payment_id BIGINT UNSIGNED NULL, actor_type VARCHAR(32) NOT NULL,
 actor_id VARCHAR(128) NULL, action VARCHAR(64) NOT NULL, details JSON NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT fk_payment_audit_payment FOREIGN KEY(payment_id) REFERENCES payments(id),
 INDEX idx_payment_audit_payment(payment_id,created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS coupon_redemptions (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, coupon_id BIGINT UNSIGNED NOT NULL, user_id BIGINT UNSIGNED NOT NULL,
 payment_id BIGINT UNSIGNED NOT NULL UNIQUE, discount_paise BIGINT UNSIGNED NOT NULL, redeemed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT fk_coupon_redemptions_coupon FOREIGN KEY(coupon_id) REFERENCES coupons(id),
 CONSTRAINT fk_coupon_redemptions_user FOREIGN KEY(user_id) REFERENCES users(id),
 CONSTRAINT fk_coupon_redemptions_payment FOREIGN KEY(payment_id) REFERENCES payments(id),
 INDEX idx_coupon_redemptions_coupon(coupon_id,redeemed_at), INDEX idx_coupon_redemptions_user(coupon_id,user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
