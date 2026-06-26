// =============================================================================
// Warraa — Payment Controller
// Webhooks: Digicel CellMoni & Vodafone MyCash
// Escrow lock, release, and payout disbursement
// =============================================================================

import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { db } from '../config/db';
import { initiateDispatch } from '../orders/order_controller';
import type {
  CellMoniWebhookPayload,
  MyCashWebhookPayload,
  TransactionRow,
  WaterOrderRow,
  ApiResponse,
} from '../types';

// ─── Constants ────────────────────────────────────────────────────────────────

const PLATFORM_FEE_RATE  = 0.08;     // 8%
const CELLMONI_SECRET    = process.env.CELLMONI_WEBHOOK_SECRET ?? '';
const MYCASH_SECRET      = process.env.MYCASH_WEBHOOK_SECRET   ?? '';

// =============================================================================
// HELPERS
// =============================================================================

/** Constant-time HMAC-SHA256 signature comparison to prevent timing attacks */
function verifyHmacSignature(
  payload: string,
  signature: string,
  secret: string,
): boolean {
  const expected = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('hex');
  try {
    return crypto.timingSafeEqual(
      Buffer.from(signature),
      Buffer.from(expected),
    );
  } catch {
    return false;
  }
}

/**
 * Core escrow-lock logic shared by both gateway webhooks.
 * 1. Update transaction → secured
 * 2. Update order → pending (ready for dispatch)
 * 3. Kick off PostGIS radial dispatch via BullMQ
 */
async function lockEscrowAndDispatch(
  orderId: string,
  gatewayReference: string,
  webhookPayload: Record<string, unknown>,
): Promise<void> {
  const client = await db.connect();

  try {
    await client.query('BEGIN');

    // Fetch order to get delivery coordinates
    const { rows: orderRows } = await client.query<
      WaterOrderRow & { delivery_lng: number; delivery_lat: number }
    >(
      `
      SELECT
        o.*,
        ST_X(o.delivery_point::geometry) AS delivery_lng,
        ST_Y(o.delivery_point::geometry) AS delivery_lat
      FROM water_orders o
      WHERE o.id = $1
      FOR UPDATE SKIP LOCKED
      `,
      [orderId],
    );

    if (orderRows.length === 0) {
      throw new Error(`Order ${orderId} not found`);
    }

    const order = orderRows[0];

    if (order.status !== 'pending') {
      // Idempotent — already processed this webhook
      console.warn(`[webhook] Order ${orderId} already in status '${order.status}', skipping`);
      await client.query('ROLLBACK');
      return;
    }

    // Update transaction status → secured
    await client.query(
      `
      UPDATE transactions
      SET    status              = 'secured',
             gateway_reference   = $2,
             webhook_payload     = $3,
             webhook_received_at = NOW(),
             updated_at          = NOW()
      WHERE  order_id = $1
      `,
      [orderId, gatewayReference, JSON.stringify(webhookPayload)],
    );

    // Order stays as 'pending' — dispatch will move it to 'assigned'
    // (order was created as pending already, no status change needed here)

    await client.query('COMMIT');

    // Kick off dispatch outside the DB transaction (non-blocking)
    await initiateDispatch(
      orderId,
      order.customer_id,
      order.delivery_lng,
      order.delivery_lat,
    );

    console.info(`[webhook] Escrow locked for order ${orderId}. Dispatch initiated.`);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// =============================================================================
// WEBHOOK HANDLER  POST /api/v1/payments/webhook
// =============================================================================

/**
 * Unified webhook receiver for both CellMoni and MyCash.
 * Gateway is identified via the `X-Gateway` header set by the provider.
 */
export async function handlePaymentWebhook(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const gateway = (req.headers['x-gateway'] as string | undefined)?.toLowerCase();

    // ── CellMoni ─────────────────────────────────────────────────────────────
    if (gateway === 'cellmoni') {
      const signature = req.headers['x-cellmoni-signature'] as string | undefined;
      const rawBody   = (req as any).rawBody as string;  // set by express.json verify

      if (!signature || !verifyHmacSignature(rawBody, signature, CELLMONI_SECRET)) {
        res.status(401).json({ success: false, error: 'Invalid CellMoni signature' });
        return;
      }

      const payload = req.body as CellMoniWebhookPayload;

      if (payload.event === 'payment.success') {
        const orderId = payload.metadata?.order_id;
        if (!orderId) {
          res.status(400).json({ success: false, error: 'Missing metadata.order_id' });
          return;
        }

        // Update transaction amount from gateway (source of truth)
        await db.query(
          `UPDATE transactions SET amount = $1 WHERE order_id = $2`,
          [payload.amount, orderId],
        );

        await lockEscrowAndDispatch(orderId, payload.transaction_id, payload as any);
      }

      // Acknowledge receipt immediately — gateway won't retry if 200
      res.status(200).json({ received: true });
      return;
    }

    // ── MyCash ────────────────────────────────────────────────────────────────
    if (gateway === 'mycash') {
      const signature = req.headers['x-mycash-hash'] as string | undefined;
      const rawBody   = (req as any).rawBody as string;

      if (!signature || !verifyHmacSignature(rawBody, signature, MYCASH_SECRET)) {
        res.status(401).json({ success: false, error: 'Invalid MyCash signature' });
        return;
      }

      const payload = req.body as MyCashWebhookPayload;

      if (payload.status === 'SUCCESS') {
        const orderId = payload.ext_ref;
        if (!orderId) {
          res.status(400).json({ success: false, error: 'Missing ext_ref (order_id)' });
          return;
        }

        await db.query(
          `UPDATE transactions SET amount = $1 WHERE order_id = $2`,
          [payload.value, orderId],
        );

        await lockEscrowAndDispatch(orderId, payload.ref_no, payload as any);
      }

      res.status(200).json({ received: true });
      return;
    }

    // Unknown gateway
    res.status(400).json({
      success: false,
      error: 'Unknown payment gateway. Set X-Gateway header to cellmoni or mycash.',
    } satisfies ApiResponse);
  } catch (err) {
    next(err);
  }
}

// =============================================================================
// ESCROW RELEASE  POST /api/v1/orders/:id/release
// Called by: customer (after confirming delivery) OR admin (override)
// =============================================================================

export async function releaseEscrow(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const releasedBy: string = (req as any).user.sub;
    const userRole: string   = (req as any).user.role;
    const orderId            = req.params.id;

    const client = await db.connect();

    try {
      await client.query('BEGIN');

      // Fetch order + transaction with row lock
      const { rows: orderRows } = await client.query<
        WaterOrderRow & { tx_id: string; amount: string; tx_status: string; driver_id_tx: string }
      >(
        `
        SELECT
          o.*,
          t.id       AS tx_id,
          t.amount,
          t.status   AS tx_status,
          t.driver_id AS driver_id_tx
        FROM  water_orders  o
        JOIN  transactions  t ON t.order_id = o.id
        WHERE o.id = $1
        FOR UPDATE OF o, t
        `,
        [orderId],
      );

      if (orderRows.length === 0) {
        await client.query('ROLLBACK');
        res.status(404).json({ success: false, error: 'Order not found' } satisfies ApiResponse);
        return;
      }

      const order = orderRows[0];

      // ── Authorization check ───────────────────────────────────────────────
      const isCustomerOwner  = order.customer_id === releasedBy && userRole === 'customer';
      const isAdmin          = userRole === 'admin';

      if (!isCustomerOwner && !isAdmin) {
        await client.query('ROLLBACK');
        res.status(403).json({
          success: false,
          error: 'Only the order customer or an admin may release escrow',
        } satisfies ApiResponse);
        return;
      }

      // ── State guard ───────────────────────────────────────────────────────
      const releasableStatuses = ['delivered', 'disputed'];
      if (!releasableStatuses.includes(order.status)) {
        await client.query('ROLLBACK');
        res.status(409).json({
          success: false,
          error: `Cannot release escrow when order is in '${order.status}' state`,
          code:  'INVALID_STATE',
        } satisfies ApiResponse);
        return;
      }

      if (order.tx_status !== 'secured' && order.tx_status !== 'disputed') {
        await client.query('ROLLBACK');
        res.status(409).json({
          success: false,
          error: `Transaction is in '${order.tx_status}' state, not eligible for release`,
          code:  'TX_INVALID_STATE',
        } satisfies ApiResponse);
        return;
      }

      // ── Fee calculation ───────────────────────────────────────────────────
      const amount      = parseFloat(order.amount);
      const platformFee = parseFloat((amount * PLATFORM_FEE_RATE).toFixed(2));
      const driverPayout = parseFloat((amount - platformFee).toFixed(2));

      // ── Update transaction → success ──────────────────────────────────────
      await client.query(
        `
        UPDATE transactions
        SET    status        = 'success',
               platform_fee  = $2,
               driver_payout = $3,
               driver_id     = $4,
               released_by   = $5,
               released_at   = NOW(),
               updated_at    = NOW()
        WHERE  id = $1
        `,
        [order.tx_id, platformFee, driverPayout, order.driver_id, releasedBy],
      );

      // ── Update order → confirmed ──────────────────────────────────────────
      await client.query(
        `
        UPDATE water_orders
        SET    status       = 'confirmed',
               confirmed_at = NOW(),
               updated_at   = NOW()
        WHERE  id = $1
        `,
        [orderId],
      );

      // ── Free driver back to available ─────────────────────────────────────
      if (order.driver_id) {
        await client.query(
          `UPDATE drivers_on_duty SET is_available = TRUE WHERE driver_id = $1`,
          [order.driver_id],
        );
      }

      // ── Audit log ─────────────────────────────────────────────────────────
      await client.query(
        `
        INSERT INTO audit_log (entity, entity_id, actor_id, action, delta)
        VALUES ('order', $1, $2, 'escrow_released', $3)
        `,
        [
          orderId,
          releasedBy,
          JSON.stringify({ amount, platformFee, driverPayout, releasedBy, role: userRole }),
        ],
      );

      await client.query('COMMIT');

      // ── Payout disbursement (fire-and-forget mock) ────────────────────────
      void issuePayout({
        driverId:     order.driver_id!,
        amount:       driverPayout,
        orderId,
        gateway:      'cellmoni',   // TODO: use driver's preferred payout method
      }).catch((err) =>
        console.error('[payout] Disbursement failed:', err.message),
      );

      res.json({
        success: true,
        data: {
          orderId,
          status:       'confirmed',
          amount,
          platform_fee: platformFee,
          driver_payout: driverPayout,
          released_by:   releasedBy,
        },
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

// =============================================================================
// ADMIN: ESCROW REFUND  POST /api/v1/orders/:id/refund
// Admin-only route to refund customer when dispute is resolved in their favour
// =============================================================================

export async function adminRefundEscrow(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const adminId  = (req as any).user.sub;
    const userRole = (req as any).user.role;
    const orderId  = req.params.id;

    if (userRole !== 'admin') {
      res.status(403).json({ success: false, error: 'Admin access required' } satisfies ApiResponse);
      return;
    }

    const client = await db.connect();
    try {
      await client.query('BEGIN');

      await client.query(
        `
        UPDATE transactions
        SET    status = 'failed', released_by = $2, released_at = NOW(), updated_at = NOW()
        WHERE  order_id = $1 AND status IN ('secured', 'disputed')
        `,
        [orderId, adminId],
      );

      await client.query(
        `
        UPDATE water_orders
        SET    status = 'confirmed', resolved_by = $2, resolved_at = NOW(), updated_at = NOW()
        WHERE  id = $1
        `,
        [orderId, adminId],
      );

      await client.query(
        `
        INSERT INTO audit_log (entity, entity_id, actor_id, action, delta)
        VALUES ('order', $1, $2, 'admin_escrow_refunded', $3)
        `,
        [orderId, adminId, JSON.stringify({ adminId, action: 'refund' })],
      );

      await client.query('COMMIT');

      // TODO: trigger actual mobile-money refund API call
      console.info(`[admin] Escrow refunded for order ${orderId} by admin ${adminId}`);

      res.json({ success: true, data: { orderId, action: 'refund_issued' } } satisfies ApiResponse);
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

// =============================================================================
// PAYOUT STUB — replace with real gateway SDK calls
// =============================================================================

interface PayoutParams {
  driverId: string;
  amount: number;
  orderId: string;
  gateway: 'cellmoni' | 'mycash';
}

async function issuePayout(params: PayoutParams): Promise<void> {
  // Example: POST to CellMoni Business Pay API
  // await cellMoniClient.businessPay({ msisdn: driverPhone, amount: params.amount, ref: params.orderId });
  console.info(
    `[payout] ✓ PGK ${params.amount.toFixed(2)} → driver ${params.driverId} ` +
    `via ${params.gateway} for order ${params.orderId}`,
  );
}
