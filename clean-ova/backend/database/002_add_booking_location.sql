-- Run this once when upgrading an existing Clean Ova database.
ALTER TABLE bookings ADD COLUMN customer_lat DECIMAL(10,8) NULL AFTER address;
ALTER TABLE bookings ADD COLUMN customer_lng DECIMAL(11,8) NULL AFTER customer_lat;
