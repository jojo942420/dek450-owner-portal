CREATE TABLE IF NOT EXISTS checkout_test_orders (
  merchant VARCHAR(12) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  order_id VARCHAR(90) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  reference VARCHAR(48) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  amount INT UNSIGNED NOT NULL CHECK (amount > 0),
  checkout_url VARCHAR(255) CHARACTER SET ascii,
  transaction_id VARCHAR(32) CHARACTER SET ascii,
  paid_at TIMESTAMP NULL,
  PRIMARY KEY (merchant, order_id),
  UNIQUE KEY unique_reference (reference),
  UNIQUE KEY unique_merchant_transaction (merchant, transaction_id)
);
