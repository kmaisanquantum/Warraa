-- =============================================================================
-- Warraa IaaS Platform — PostgreSQL + PostGIS Schema
-- Water infrastructure utility platform, Port Moresby, Papua New Guinea
-- =============================================================================

-- Enable PostGIS spatial extension
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- =============================================================================
-- USERS
-- =============================================================================
CREATE TYPE user_role AS ENUM ('customer', 'provider', 'admin');

CREATE TABLE users (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  role            user_role NOT NULL,
  full_name       VARCHAR(120) NOT NULL,
  phone_number    VARCHAR(20) NOT NULL UNIQUE,   -- Primary identifier in PNG (mobile-first)
  email           VARCHAR(255) UNIQUE,
  password_hash   TEXT NOT NULL,
  is_verified     BOOLEAN NOT NULL DEFAULT FALSE,
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  fcm_token       TEXT,                          -- Firebase Cloud Messaging for push notifications
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_users_phone ON users (phone_number);
CREATE INDEX idx_users_role  ON users (role);

-- =============================================================================
-- CUSTOMER PROFILES
-- =============================================================================
CREATE TABLE customer_profiles (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- Fixed household delivery coordinates (lat/lng stored as PostGIS point)
  delivery_point  GEOMETRY(Point, 4326),
  address_label   TEXT,                          -- e.g. "Section 15, Hohola"
  tank_capacity_l INTEGER,                       -- litres — e.g. 4500
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_customer_delivery_point ON customer_profiles USING GIST (delivery_point);
CREATE UNIQUE INDEX idx_customer_user    ON customer_profiles (user_id);

-- =============================================================================
-- DRIVER / PROVIDER PROFILES
-- =============================================================================
CREATE TABLE provider_profiles (
  id                UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id           UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  truck_plate       VARCHAR(20) NOT NULL,
  tank_capacity_l   INTEGER NOT NULL,            -- Max litres per truck load
  is_approved       BOOLEAN NOT NULL DEFAULT FALSE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX idx_provider_user ON provider_profiles (user_id);

-- =============================================================================
-- DRIVERS ON DUTY  (live spatial heartbeat table)
-- =============================================================================
CREATE TABLE drivers_on_duty (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  driver_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  location        GEOMETRY(Point, 4326) NOT NULL, -- Live GPS coordinates
  heading_deg     SMALLINT,                        -- 0-360 bearing
  speed_kmh       NUMERIC(5,2),
  is_available    BOOLEAN NOT NULL DEFAULT TRUE,   -- FALSE when servicing an order
  last_seen_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Spatial index critical for ST_DWithin radial dispatch queries
CREATE INDEX idx_drivers_on_duty_location   ON drivers_on_duty USING GIST (location);
CREATE INDEX idx_drivers_on_duty_available  ON drivers_on_duty (is_available);
CREATE UNIQUE INDEX idx_drivers_on_duty_uid ON drivers_on_duty (driver_id);

-- =============================================================================
-- WATER ORDERS
-- =============================================================================
CREATE TYPE order_status AS ENUM (
  'pending',      -- Escrow locked, awaiting driver assignment
  'assigned',     -- Driver accepted the bounty
  'dispatched',   -- Driver en-route
  'delivered',    -- Driver marked delivered + meter photo uploaded
  'confirmed',    -- Customer confirmed receipt → triggers payout
  'disputed'      -- Customer raised a dispute
);

CREATE TABLE water_orders (
  id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  customer_id         UUID NOT NULL REFERENCES users(id),
  driver_id           UUID REFERENCES users(id),             -- NULL until assigned
  status              order_status NOT NULL DEFAULT 'pending',

  -- Volume requested
  volume_requested_l  INTEGER NOT NULL,                      -- in litres
  delivery_point      GEOMETRY(Point, 4326) NOT NULL,        -- snapshot of customer coord

  -- Driver assignment tracking
  assigned_at         TIMESTAMPTZ,
  dispatched_at       TIMESTAMPTZ,
  delivered_at        TIMESTAMPTZ,
  confirmed_at        TIMESTAMPTZ,

  -- Completion evidence
  meter_photo_url     TEXT,                                  -- S3/CDN URL uploaded by driver
  driver_notes        TEXT,

  -- Dispute
  dispute_reason      TEXT,
  dispute_raised_at   TIMESTAMPTZ,
  resolved_by         UUID REFERENCES users(id),             -- admin user
  resolved_at         TIMESTAMPTZ,

  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_orders_customer  ON water_orders (customer_id);
CREATE INDEX idx_orders_driver    ON water_orders (driver_id);
CREATE INDEX idx_orders_status    ON water_orders (status);
CREATE INDEX idx_orders_delivery  ON water_orders USING GIST (delivery_point);

-- =============================================================================
-- TRANSACTIONS  (Escrow Ledger)
-- =============================================================================
CREATE TYPE payment_gateway AS ENUM ('cellmoni', 'mycash');
CREATE TYPE transaction_status AS ENUM (
  'pending',    -- Payment initiated by customer
  'secured',    -- Mobile money webhook confirmed → escrow locked
  'success',    -- Payout disbursed to driver
  'failed',     -- Payment gateway error
  'disputed'    -- Linked to a disputed order
);

CREATE TABLE transactions (
  id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  order_id            UUID NOT NULL REFERENCES water_orders(id),
  customer_id         UUID NOT NULL REFERENCES users(id),
  driver_id           UUID REFERENCES users(id),

  -- Financials (Papua New Guinea Kina — PGK)
  amount              NUMERIC(12, 2) NOT NULL,               -- Total customer paid
  platform_fee        NUMERIC(12, 2),                        -- Calculated at release (8%)
  driver_payout       NUMERIC(12, 2),                        -- amount - platform_fee

  payment_gateway     payment_gateway NOT NULL,
  gateway_reference   TEXT,                                  -- External txn ID from CellMoni/MyCash
  status              transaction_status NOT NULL DEFAULT 'pending',

  -- Webhook receipt
  webhook_payload     JSONB,                                 -- Raw webhook stored for audit
  webhook_received_at TIMESTAMPTZ,

  -- Release
  released_by         UUID REFERENCES users(id),            -- customer or admin
  released_at         TIMESTAMPTZ,

  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_txn_order    ON transactions (order_id);
CREATE INDEX idx_txn_customer ON transactions (customer_id);
CREATE INDEX idx_txn_status   ON transactions (status);

-- =============================================================================
-- IN-APP CHAT  (Order-scoped messages between customer ↔ driver)
-- =============================================================================
CREATE TABLE order_messages (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  order_id    UUID NOT NULL REFERENCES water_orders(id) ON DELETE CASCADE,
  sender_id   UUID NOT NULL REFERENCES users(id),
  body        TEXT,
  media_url   TEXT,                  -- Optional image attachment
  sent_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_messages_order ON order_messages (order_id, sent_at);

-- =============================================================================
-- AUDIT LOG
-- =============================================================================
CREATE TABLE audit_log (
  id          BIGSERIAL PRIMARY KEY,
  entity      VARCHAR(60) NOT NULL,   -- 'order' | 'transaction' | 'user'
  entity_id   UUID NOT NULL,
  actor_id    UUID REFERENCES users(id),
  action      VARCHAR(80) NOT NULL,
  delta       JSONB,                  -- Before/after snapshot
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_audit_entity ON audit_log (entity, entity_id);

-- =============================================================================
-- AUTO-UPDATE updated_at trigger
-- =============================================================================
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_users_updated_at
  BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_orders_updated_at
  BEFORE UPDATE ON water_orders
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_txn_updated_at
  BEFORE UPDATE ON transactions
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
