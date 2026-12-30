ALTER TABLE order_deliveries ADD COLUMN delivery_otp_hash TEXT;
ALTER TABLE order_deliveries ADD COLUMN delivery_otp_expires_at INTEGER;
ALTER TABLE order_deliveries ADD COLUMN delivery_otp_attempts INTEGER NOT NULL DEFAULT 0;
