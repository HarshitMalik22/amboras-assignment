-- =============================================================
-- Amboras Analytics Schema
-- Design: Hybrid aggregation (write-time + read-time fallback)
-- =============================================================

-- Raw events table — append-only, partitioned by day in production
CREATE TABLE IF NOT EXISTS events (
  id            BIGSERIAL     NOT NULL,
  event_id      VARCHAR(64)   NOT NULL,
  store_id      VARCHAR(64)   NOT NULL,
  event_type    VARCHAR(32)   NOT NULL,  -- page_view|add_to_cart|remove_from_cart|checkout_started|purchase
  product_id    VARCHAR(64),
  amount        NUMERIC(12,2) DEFAULT 0,
  currency      VARCHAR(8)    DEFAULT 'USD',
  created_at    TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  PRIMARY KEY (id, created_at)  -- composite for future partitioning
) PARTITION BY RANGE (created_at);

-- Create partitions for current month + next month (prod: automate this)
CREATE TABLE IF NOT EXISTS events_2026_03
  PARTITION OF events
  FOR VALUES FROM ('2026-03-01') TO ('2026-04-01');

CREATE TABLE IF NOT EXISTS events_2026_04
  PARTITION OF events
  FOR VALUES FROM ('2026-04-01') TO ('2026-05-01');

-- Default partition catches anything outside defined ranges
CREATE TABLE IF NOT EXISTS events_default
  PARTITION OF events DEFAULT;

-- Indexes on raw events
-- IMPORTANT: On partitioned tables, unique indexes must include the partition key (created_at).
-- This is a PostgreSQL requirement — partial uniqueness per partition is enforced locally.
CREATE UNIQUE INDEX IF NOT EXISTS idx_events_event_id ON events (event_id, created_at);
CREATE INDEX IF NOT EXISTS idx_events_store_time ON events (store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_store_type ON events (store_id, event_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_product ON events (store_id, product_id, created_at DESC)
  WHERE product_id IS NOT NULL;

-- =============================================================
-- Pre-aggregated daily metrics
-- Updated at write-time via INSERT ... ON CONFLICT DO UPDATE
-- This is the primary read path for overview queries
-- =============================================================
CREATE TABLE IF NOT EXISTS daily_metrics (
  store_id        VARCHAR(64)   NOT NULL,
  date            DATE          NOT NULL,
  page_views      BIGINT        NOT NULL DEFAULT 0,
  add_to_carts    BIGINT        NOT NULL DEFAULT 0,
  remove_from_carts BIGINT      NOT NULL DEFAULT 0,
  checkouts       BIGINT        NOT NULL DEFAULT 0,
  purchases       BIGINT        NOT NULL DEFAULT 0,
  revenue         NUMERIC(14,2) NOT NULL DEFAULT 0,
  updated_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  PRIMARY KEY (store_id, date)
);

-- Backward-compatible patch for existing DBs created before remove_from_carts existed
ALTER TABLE daily_metrics
  ADD COLUMN IF NOT EXISTS remove_from_carts BIGINT NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_daily_metrics_store_date ON daily_metrics (store_id, date DESC);

-- =============================================================
-- Pre-aggregated product metrics (daily granularity)
-- =============================================================
CREATE TABLE IF NOT EXISTS product_daily_metrics (
  store_id        VARCHAR(64)   NOT NULL,
  product_id      VARCHAR(64)   NOT NULL,
  date            DATE          NOT NULL,
  units_sold      BIGINT        NOT NULL DEFAULT 0,
  revenue         NUMERIC(14,2) NOT NULL DEFAULT 0,
  updated_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  PRIMARY KEY (store_id, product_id, date)
);

CREATE INDEX IF NOT EXISTS idx_product_metrics_store_date ON product_daily_metrics (store_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_product_metrics_revenue ON product_daily_metrics (store_id, revenue DESC);
CREATE INDEX IF NOT EXISTS idx_product_metrics_store_date_revenue
  ON product_daily_metrics (store_id, date DESC, revenue DESC);

-- =============================================================
-- Minute-level metrics for fast rolling-window reads
-- =============================================================
CREATE TABLE IF NOT EXISTS minute_metrics (
  store_id        VARCHAR(64)   NOT NULL,
  minute_bucket   TIMESTAMPTZ   NOT NULL,
  page_views      BIGINT        NOT NULL DEFAULT 0,
  purchases       BIGINT        NOT NULL DEFAULT 0,
  total_events    BIGINT        NOT NULL DEFAULT 0,
  revenue         NUMERIC(14,2) NOT NULL DEFAULT 0,
  updated_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  PRIMARY KEY (store_id, minute_bucket)
);

CREATE INDEX IF NOT EXISTS idx_minute_metrics_store_bucket
  ON minute_metrics (store_id, minute_bucket DESC);

-- =============================================================
-- Store-level analytics watermarks for O(1) cache invalidation
-- =============================================================
CREATE TABLE IF NOT EXISTS store_analytics_watermarks (
  store_id      VARCHAR(64) PRIMARY KEY,
  version       BIGINT      NOT NULL DEFAULT 0,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- =============================================================
-- Stores table (simple multi-tenant anchor)
-- =============================================================
CREATE TABLE IF NOT EXISTS stores (
  store_id    VARCHAR(64)   PRIMARY KEY,
  store_name  VARCHAR(256)  NOT NULL,
  owner_email VARCHAR(256)  NOT NULL,
  created_at  TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

-- Seed some demo stores
INSERT INTO stores (store_id, store_name, owner_email) VALUES
  ('store_alpha',  'Alpha Gear',      'owner@alphagear.com'),
  ('store_beta',   'Beta Boutique',   'owner@betaboutique.com'),
  ('store_gamma',  'Gamma Gadgets',   'owner@gammagadgets.com')
ON CONFLICT DO NOTHING;
