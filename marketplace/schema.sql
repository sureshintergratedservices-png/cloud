PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
 id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
 name TEXT NOT NULL, phone TEXT, role TEXT NOT NULL CHECK(role IN ('customer','seller','admin')),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','active','suspended','blocked')),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS stores (
 id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id), name TEXT NOT NULL,
 slug TEXT NOT NULL UNIQUE, description TEXT, logo_url TEXT, status TEXT NOT NULL DEFAULT 'pending'
 CHECK(status IN ('pending','active','rejected','suspended')), commission_bps INTEGER NOT NULL DEFAULT 1000,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS categories (
 id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, slug TEXT NOT NULL UNIQUE, icon TEXT
);
CREATE TABLE IF NOT EXISTS products (
 id TEXT PRIMARY KEY, store_id TEXT NOT NULL REFERENCES stores(id), category_id TEXT REFERENCES categories(id),
 name TEXT NOT NULL, description TEXT, price_paise INTEGER NOT NULL CHECK(price_paise>=0),
 mrp_paise INTEGER, stock INTEGER NOT NULL DEFAULT 0 CHECK(stock>=0), image_url TEXT,
 status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','active','rejected','archived')),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS orders (
 id TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES users(id), order_number TEXT NOT NULL UNIQUE,
 status TEXT NOT NULL DEFAULT 'placed' CHECK(status IN ('placed','confirmed','packed','shipped','delivered','cancelled','refunded')),
 subtotal_paise INTEGER NOT NULL, delivery_paise INTEGER NOT NULL DEFAULT 0, total_paise INTEGER NOT NULL,
 address_json TEXT NOT NULL, payment_status TEXT NOT NULL DEFAULT 'pending'
 CHECK(payment_status IN ('pending','paid','failed','refunded')), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS order_items (
 id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id), product_id TEXT NOT NULL REFERENCES products(id),
 store_id TEXT NOT NULL REFERENCES stores(id), quantity INTEGER NOT NULL CHECK(quantity>0),
 unit_price_paise INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'placed'
);
CREATE TABLE IF NOT EXISTS payouts (
 id TEXT PRIMARY KEY, store_id TEXT NOT NULL REFERENCES stores(id), amount_paise INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','paid','rejected')),
 reference TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS sessions (
 token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_products_store_status ON products(store_id,status);
CREATE INDEX IF NOT EXISTS idx_products_category_status ON products(category_id,status);
CREATE INDEX IF NOT EXISTS idx_orders_customer_created ON orders(customer_id,created_at);
CREATE INDEX IF NOT EXISTS idx_order_items_store_status ON order_items(store_id,status);
