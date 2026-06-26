// =============================================================================
// Warraa — Order Controller
// PostGIS radial dispatch + Redis 60-second cascade fallback
// =============================================================================

import { Request, Response, NextFunction } from 'express';
import { Queue, Worker, Job } from 'bullmq';
import { db, redis, REDIS_KEYS } from '../config/db';
import type {
  NearbyDriver,
  DispatchJob,
  WaterOrderRow,
  TransactionRow,
  ApiResponse,
} from '../types';

// ─── Constants ────────────────────────────────────────────────────────────────

const DISPATCH_RADIUS_M   = 5_000;   // 5 km in metres
const ACCEPT_WINDOW_MS    = 60_000;  // 60-second accept window per driver
const PLATFORM_FEE_RATE   = 0.08;   // 8% platform fee
const BULLMQ_CONNECTION   = { connection: redis };

// ─── BullMQ Queue ─────────────────────────────────────────────────────────────

export const dispatchQueue = new Queue<DispatchJob>('warraa-dispatch', {
  ...BULLMQ_CONNECTION,
  defaultJobOptions: {
    attempts: 1,
    removeOnComplete: true,
    removeOnFail: 500,
  },
});

// =============================================================================
// DISPATCH WORKER
// Processes one driver offer at a time; cascades to next if no acceptance
// =============================================================================

export const dispatchWorker = new Worker<DispatchJob>(
  'warraa-dispatch',
  async (job: Job<DispatchJob>) => {
    const { orderId, driverQueue, currentIndex, customerId } = job.data;

    if (currentIndex >= driverQueue.length) {
      // All nearby drivers exhausted — notify customer and mark order stalled
      await db.query(
        `UPDATE water_orders SET status = 'pending', updated_at = NOW()
         WHERE id = $1`,
        [orderId],
      );
      console.warn(`[dispatch] No driver accepted order ${orderId} — queue exhausted`);
      // TODO: push FCM notification to customer informing them
      return;
    }

    const driverId = driverQueue[currentIndex];

    // ── Write active lock key with 60-second TTL ──────────────────────────────
    const lockKey = REDIS_KEYS.driverLock(orderId, driverId);
    await redis.set(lockKey, '1', 'PX', ACCEPT_WINDOW_MS);

    // ── Store current job metadata for accept endpoint ────────────────────────
    await redis.hset(REDIS_KEYS.jobMeta(orderId), {
      orderId,
      driverId,
      currentIndex: String(currentIndex),
      customerId,
      driverQueue: JSON.stringify(driverQueue),
    });

    console.info(
      `[dispatch] Order ${orderId} offered to driver ${driverId} ` +
      `(slot ${currentIndex + 1}/${driverQueue.length}), 60s window open`,
    );

    // ── Push FCM notification to driver (fire-and-forget) ────────────────────
    await notifyDriver(driverId, orderId, job.data).catch((err) =>
      console.error('[dispatch] FCM notify failed:', err.message),
    );

    // ── Schedule cascade job to fire in 60 seconds ────────────────────────────
    await dispatchQueue.add(
      'cascade',
      { ...job.data, currentIndex: currentIndex + 1 },
      { delay: ACCEPT_WINDOW_MS },
    );
  },
  BULLMQ_CONNECTION,
);

dispatchWorker.on('failed', (job, err) => {
  console.error(`[dispatch-worker] Job ${job?.id} failed:`, err.message);
});

// =============================================================================
// HELPERS
// =============================================================================

/**
 * Run PostGIS ST_DWithin + ST_Distance to find available drivers
 * ordered by proximity within DISPATCH_RADIUS_M.
 */
async function findNearbyDrivers(
  lng: number,
  lat: number,
): Promise<NearbyDriver[]> {
  const { rows } = await db.query<NearbyDriver>(
    `
    SELECT
      d.driver_id,
      u.full_name,
      u.phone_number,
      u.fcm_token,
      ROUND(
        ST_Distance(
          d.location::geography,
          ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography
        )
      ) AS distance_m
    FROM  drivers_on_duty d
    JOIN  users            u ON u.id = d.driver_id
    WHERE d.is_available = TRUE
      AND ST_DWithin(
            d.location::geography,
            ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
            $3
          )
    ORDER BY distance_m ASC
    LIMIT 20
    `,
    [lng, lat, DISPATCH_RADIUS_M],
  );

  return rows;
}

/** Stub — replace with Firebase Admin SDK in production */
async function notifyDriver(
  driverId: string,
  orderId: string,
  job: DispatchJob,
): Promise<void> {
  console.info(`[fcm] → driver ${driverId} notified for order ${orderId}`);
  // await firebaseAdmin.messaging().send({ token: fcmToken, data: { orderId } });
}

// =============================================================================
// CONTROLLER FUNCTIONS
// =============================================================================

/**
 * POST /api/v1/orders
 * Customer places a new water order (before payment). Creates a pending order.
 */
export async function createOrder(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const customerId: string = (req as any).user.sub;
    const {
      volume_requested_l,
      delivery_lng,
      delivery_lat,
    }: {
      volume_requested_l: number;
      delivery_lng: number;
      delivery_lat: number;
    } = req.body;

    if (!volume_requested_l || !delivery_lng || !delivery_lat) {
      res.status(400).json({
        success: false,
        error: 'volume_requested_l, delivery_lng, and delivery_lat are required',
      } satisfies ApiResponse);
      return;
    }

    const { rows } = await db.query<WaterOrderRow>(
      `
      INSERT INTO water_orders
        (customer_id, volume_requested_l, delivery_point)
      VALUES
        ($1, $2, ST_SetSRID(ST_MakePoint($3, $4), 4326))
      RETURNING *
      `,
      [customerId, volume_requested_l, delivery_lng, delivery_lat],
    );

    const order = rows[0];

    res.status(201).json({
      success: true,
      data: { orderId: order.id, status: order.status },
    } satisfies ApiResponse);
  } catch (err) {
    next(err);
  }
}

/**
 * Internal: called after payment webhook confirms escrow is locked.
 * Runs the PostGIS spatial query and pushes the first dispatch job.
 */
export async function initiateDispatch(
  orderId: string,
  customerId: string,
  deliveryLng: number,
  deliveryLat: number,
): Promise<void> {
  const nearbyDrivers = await findNearbyDrivers(deliveryLng, deliveryLat);

  if (nearbyDrivers.length === 0) {
    console.warn(`[dispatch] No drivers within ${DISPATCH_RADIUS_M}m of order ${orderId}`);
    // Notify customer — no drivers available right now
    return;
  }

  const driverQueue = nearbyDrivers.map((d) => d.driver_id);

  const jobPayload: DispatchJob = {
    jobId:       orderId,
    orderId,
    driverQueue,
    currentIndex: 0,
    customerId,
    deliveryLng,
    deliveryLat,
  };

  await dispatchQueue.add('initial-offer', jobPayload, { delay: 0 });

  console.info(
    `[dispatch] Order ${orderId} queued. ${driverQueue.length} candidate drivers.`,
  );
}

/**
 * POST /api/v1/orders/:id/accept
 * Driver accepts an offered job within the 60-second window.
 */
export async function acceptOrder(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const driverId: string = (req as any).user.sub;
    const orderId = req.params.id;

    // Check that this driver holds the active lock for this order
    const lockKey = REDIS_KEYS.driverLock(orderId, driverId);
    const lockExists = await redis.get(lockKey);

    if (!lockExists) {
      res.status(409).json({
        success: false,
        error: 'Accept window expired or job no longer available',
        code: 'LOCK_EXPIRED',
      } satisfies ApiResponse);
      return;
    }

    // Atomically delete lock and claim the job
    await redis.del(lockKey);
    await redis.del(REDIS_KEYS.jobMeta(orderId));

    // Mark order as assigned and driver as unavailable — use a transaction
    const client = await db.connect();
    try {
      await client.query('BEGIN');

      const { rows } = await client.query<WaterOrderRow>(
        `
        UPDATE water_orders
        SET    status = 'assigned', driver_id = $1, assigned_at = NOW(), updated_at = NOW()
        WHERE  id = $2 AND status = 'pending'
        RETURNING *
        `,
        [driverId, orderId],
      );

      if (rows.length === 0) {
        await client.query('ROLLBACK');
        res.status(409).json({
          success: false,
          error: 'Order is no longer available for assignment',
          code: 'ORDER_UNAVAILABLE',
        } satisfies ApiResponse);
        return;
      }

      await client.query(
        `UPDATE drivers_on_duty SET is_available = FALSE WHERE driver_id = $1`,
        [driverId],
      );

      await client.query('COMMIT');

      res.json({
        success: true,
        data: { orderId, status: 'assigned', message: 'Job accepted. Head to customer location.' },
      } satisfies ApiResponse);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/v1/orders/:id/dispatch
 * Driver marks themselves as en-route.
 */
export async function markDispatched(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const driverId: string = (req as any).user.sub;
    const orderId = req.params.id;

    await db.query(
      `
      UPDATE water_orders
      SET    status = 'dispatched', dispatched_at = NOW(), updated_at = NOW()
      WHERE  id = $1 AND driver_id = $2 AND status = 'assigned'
      `,
      [orderId, driverId],
    );

    res.json({ success: true, data: { orderId, status: 'dispatched' } } satisfies ApiResponse);
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/v1/orders/:id/deliver
 * Driver marks delivery complete + provides meter photo URL.
 * meter_photo_url is required before status can advance.
 */
export async function markDelivered(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const driverId: string    = (req as any).user.sub;
    const orderId             = req.params.id;
    const { meter_photo_url, driver_notes }: {
      meter_photo_url: string;
      driver_notes?: string;
    } = req.body;

    if (!meter_photo_url) {
      res.status(400).json({
        success: false,
        error: 'meter_photo_url is required before marking delivered',
        code: 'PHOTO_REQUIRED',
      } satisfies ApiResponse);
      return;
    }

    const { rowCount } = await db.query(
      `
      UPDATE water_orders
      SET    status = 'delivered',
             delivered_at = NOW(),
             meter_photo_url = $3,
             driver_notes = $4,
             updated_at = NOW()
      WHERE  id = $1 AND driver_id = $2 AND status = 'dispatched'
      `,
      [orderId, driverId, meter_photo_url, driver_notes ?? null],
    );

    if (!rowCount) {
      res.status(404).json({
        success: false,
        error: 'Order not found or not in dispatched state',
      } satisfies ApiResponse);
      return;
    }

    res.json({ success: true, data: { orderId, status: 'delivered' } } satisfies ApiResponse);
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/v1/orders/:id
 * Fetch single order with transaction data.
 */
export async function getOrder(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId   = (req as any).user.sub;
    const orderId  = req.params.id;
    const userRole = (req as any).user.role;

    const { rows } = await db.query(
      `
      SELECT
        o.*,
        ST_X(o.delivery_point::geometry) AS delivery_lng,
        ST_Y(o.delivery_point::geometry) AS delivery_lat,
        t.amount,
        t.platform_fee,
        t.driver_payout,
        t.status AS payment_status,
        t.payment_gateway
      FROM  water_orders o
      LEFT  JOIN transactions t ON t.order_id = o.id
      WHERE o.id = $1
        AND (
          $2 = 'admin'
          OR o.customer_id = $3
          OR o.driver_id   = $3
        )
      `,
      [orderId, userRole, userId],
    );

    if (rows.length === 0) {
      res.status(404).json({ success: false, error: 'Order not found' } satisfies ApiResponse);
      return;
    }

    res.json({ success: true, data: rows[0] } satisfies ApiResponse);
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/v1/orders
 * List orders for the authenticated user (scoped by role).
 */
export async function listOrders(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId   = (req as any).user.sub;
    const userRole = (req as any).user.role;
    const statusFilter = req.query.status as string | undefined;

    const params: unknown[] = [userId, userRole];
    const statusClause = statusFilter
      ? `AND o.status = $${params.push(statusFilter)}`
      : '';

    const { rows } = await db.query(
      `
      SELECT
        o.id, o.status, o.volume_requested_l, o.created_at,
        ST_X(o.delivery_point::geometry) AS delivery_lng,
        ST_Y(o.delivery_point::geometry) AS delivery_lat,
        t.amount, t.status AS payment_status
      FROM  water_orders o
      LEFT  JOIN transactions t ON t.order_id = o.id
      WHERE (
        $2 = 'admin'
        OR o.customer_id = $1
        OR o.driver_id   = $1
      )
      ${statusClause}
      ORDER BY o.created_at DESC
      LIMIT 50
      `,
      params,
    );

    res.json({ success: true, data: rows } satisfies ApiResponse);
  } catch (err) {
    next(err);
  }
}
