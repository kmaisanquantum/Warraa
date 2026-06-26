// =============================================================================
// Warraa — Database & Redis Configuration
// =============================================================================

import { Pool } from 'pg';
import Redis from 'ioredis';

// ─── PostgreSQL pool ──────────────────────────────────────────────────────────

export const db = new Pool({
  host:     process.env.PG_HOST     || 'localhost',
  port:     Number(process.env.PG_PORT) || 5432,
  database: process.env.PG_DATABASE || 'warraa',
  user:     process.env.PG_USER     || 'warraa_app',
  password: process.env.PG_PASSWORD,
  max:      20,                       // max pool connections
  idleTimeoutMillis:    30_000,
  connectionTimeoutMillis: 5_000,
  ssl: process.env.NODE_ENV === 'production'
    ? { rejectUnauthorized: true }
    : false,
});

db.on('error', (err) => {
  console.error('[pg] Unexpected pool error:', err.message);
});

// ─── Redis clients ────────────────────────────────────────────────────────────

const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';

/** Primary Redis client — commands */
export const redis = new Redis(REDIS_URL, {
  maxRetriesPerRequest: 3,
  enableReadyCheck: true,
  lazyConnect: false,
});

/**
 * Subscriber client — dedicated connection required for keyspace notifications.
 * Redis does not allow SUBSCRIBE and regular commands on the same connection.
 */
export const redisSub = new Redis(REDIS_URL, {
  maxRetriesPerRequest: 3,
  lazyConnect: false,
});

redis.on('error',    (err) => console.error('[redis] error:', err.message));
redisSub.on('error', (err) => console.error('[redis-sub] error:', err.message));

// ─── Key namespacing helpers ──────────────────────────────────────────────────

export const REDIS_KEYS = {
  /** Sorted set of driver candidates for a job, keyed by distance score */
  dispatchQueue: (orderId: string) => `dispatch:queue:${orderId}`,
  /** Expiring lock key — used for 60-second driver accept window */
  driverLock:   (orderId: string, driverId: string) => `dispatch:lock:${orderId}:${driverId}`,
  /** Active job metadata hash */
  jobMeta:      (orderId: string) => `dispatch:job:${orderId}`,
} as const;
