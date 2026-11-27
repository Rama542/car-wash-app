-- Clean Ova Direct UPI migration. It is re-runnable and never deletes data.
-- Run it after schema.sql / 002_add_booking_location.sql for an existing database.

SET @schema_name := DATABASE();

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=@schema_name AND table_name='bookings' AND column_name='booking_state') = 0,
  'ALTER TABLE bookings ADD COLUMN booking_state ENUM(''reserved'',''confirmed'',''cancelled'') NOT NULL DEFAULT ''confirmed'' AFTER payment_status',
  'SELECT 1'
);
PREPARE cleanova_migration FROM @sql; EXECUTE cleanova_migration; DEALLOCATE PREPARE cleanova_migration;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=@schema_name AND table_name='bookings' AND column_name='payment_hold_until') = 0,
  'ALTER TABLE bookings ADD COLUMN payment_hold_until DATETIME NULL AFTER booking_state',
  'SELECT 1'
);
PREPARE cleanova_migration FROM @sql; EXECUTE cleanova_migration; DEALLOCATE PREPARE cleanova_migration;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema=@schema_name AND table_name='bookings' AND index_name='idx_booking_payment_hold') = 0,
  'CREATE INDEX idx_booking_payment_hold ON bookings (booking_state,payment_hold_until)',
  'SELECT 1'
);
PREPARE cleanova_migration FROM @sql; EXECUTE cleanova_migration; DEALLOCATE PREPARE cleanova_migration;

CREATE TABLE IF NOT EXISTS coupons (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, code VARCHAR(64) NOT NULL UNIQUE,
 discount_type ENUM('fixed','percentage') NOT NULL, discount_value_paise BIGINT UNSIGNED NULL,
 discount_percent_bps INT UNSIGNED NULL, max_discount_paise BIGINT UNSIGNED NULL,
 min_order_paise BIGINT UNSIGNED NOT NULL DEFAULT 0, first_booking_only BOOLEAN NOT NULL DEFAULT FALSE,
 usage_limit INT UNSIGNED NULL, per_user_limit INT UNSIGNED NULL, applicable_service_type VARCHAR(32) NULL,
 is_active BOOLEAN NOT NULL DEFAULT TRUE, valid_from DATETIME NULL, valid_until DATETIME NULL,
 created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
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
 INDEX idx_payments_user_created(user_id,created_at), INDEX idx_payments_status_expiry(payment_status,expires_at), INDEX idx_payments_booking(booking_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS payment_attempts (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, payment_id BIGINT UNSIGNED NOT NULL, attempt_reference VARCHAR(64) NOT NULL UNIQUE,
 launch_method VARCHAR(32) NOT NULL DEFAULT 'upi_intent', app_hint VARCHAR(64) NULL, attempt_status VARCHAR(32) NOT NULL DEFAULT 'CREATED',
 return_payload JSON NULL, launched_at DATETIME NULL, completed_at DATETIME NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT fk_payment_attempts_payment FOREIGN KEY(payment_id) REFERENCES payments(id), INDEX idx_payment_attempts_payment(payment_id,created_at)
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
 CONSTRAINT fk_refunds_payment FOREIGN KEY(payment_id) REFERENCES payments(id), CONSTRAINT fk_refunds_requested_by FOREIGN KEY(requested_by) REFERENCES users(id),
 INDEX idx_refunds_payment(payment_id,created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS payment_reconciliation (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, payment_id BIGINT UNSIGNED NOT NULL, provider VARCHAR(64) NOT NULL,
 result_status VARCHAR(32) NOT NULL, provider_status VARCHAR(128) NULL, notes VARCHAR(255) NULL, reconciled_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT fk_reconciliation_payment FOREIGN KEY(payment_id) REFERENCES payments(id), INDEX idx_reconciliation_payment(payment_id,reconciled_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS payment_audit_logs (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, payment_id BIGINT UNSIGNED NULL, actor_type VARCHAR(32) NOT NULL,
 actor_id VARCHAR(128) NULL, action VARCHAR(64) NOT NULL, details JSON NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT fk_payment_audit_payment FOREIGN KEY(payment_id) REFERENCES payments(id), INDEX idx_payment_audit_payment(payment_id,created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS coupon_redemptions (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, coupon_id BIGINT UNSIGNED NOT NULL, user_id BIGINT UNSIGNED NOT NULL,
 payment_id BIGINT UNSIGNED NOT NULL UNIQUE, discount_paise BIGINT UNSIGNED NOT NULL, redeemed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT fk_coupon_redemptions_coupon FOREIGN KEY(coupon_id) REFERENCES coupons(id),
 CONSTRAINT fk_coupon_redemptions_user FOREIGN KEY(user_id) REFERENCES users(id), CONSTRAINT fk_coupon_redemptions_payment FOREIGN KEY(payment_id) REFERENCES payments(id),
 INDEX idx_coupon_redemptions_coupon(coupon_id,redeemed_at), INDEX idx_coupon_redemptions_user(coupon_id,user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
