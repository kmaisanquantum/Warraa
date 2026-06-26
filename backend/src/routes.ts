// =============================================================================
// Warraa — Express Router
// =============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import type { JwtPayload, UserRole } from '../types';

// Controllers
import {
  createOrder,
  acceptOrder,
  markDispatched,
  markDelivered,
  getOrder,
  listOrders,
} from '../orders/order_controller';

import {
  handlePaymentWebhook,
  releaseEscrow,
  adminRefundEscrow,
} from '../payments/payment_controller';

export const router = Router();

// =============================================================================
// AUTH MIDDLEWARE
// =============================================================================

export function authenticate(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    res.status(401).json({ success: false, error: 'Missing bearer token' });
    return;
  }

  const token = header.slice(7);
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET!) as JwtPayload;
    (req as any).user = payload;
    next();
  } catch {
    res.status(401).json({ success: false, error: 'Invalid or expired token' });
  }
}

export function requireRole(...roles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const userRole: UserRole = (req as any).user?.role;
    if (!roles.includes(userRole)) {
      res.status(403).json({
        success: false,
        error: `Access restricted to: ${roles.join(', ')}`,
      });
      return;
    }
    next();
  };
}

// =============================================================================
// ROUTES
// =============================================================================

// ── Health ────────────────────────────────────────────────────────────────────
router.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'warraa-api', ts: new Date().toISOString() });
});

// ── Payments & Webhooks ───────────────────────────────────────────────────────

/**
 * POST /api/v1/payments/webhook
 * Receives deposit confirmations from CellMoni / MyCash.
 * No auth — validated by HMAC signature in controller.
 */
router.post('/payments/webhook', handlePaymentWebhook);

// ── Orders ────────────────────────────────────────────────────────────────────

router.get(
  '/orders',
  authenticate,
  listOrders,
);

router.post(
  '/orders',
  authenticate,
  requireRole('customer'),
  createOrder,
);

router.get(
  '/orders/:id',
  authenticate,
  getOrder,
);

/**
 * POST /api/v1/orders/:id/release
 * Release escrow after delivery confirmed.
 * Accessible by: customer (own order) | admin (any order)
 */
router.post(
  '/orders/:id/release',
  authenticate,
  requireRole('customer', 'admin'),
  releaseEscrow,
);

/**
 * POST /api/v1/orders/:id/refund
 * Admin-only: refund customer when dispute resolved in their favour.
 */
router.post(
  '/orders/:id/refund',
  authenticate,
  requireRole('admin'),
  adminRefundEscrow,
);

/** Driver: accept a dispatched job within 60-second window */
router.post(
  '/orders/:id/accept',
  authenticate,
  requireRole('provider'),
  acceptOrder,
);

/** Driver: mark en-route */
router.post(
  '/orders/:id/dispatch',
  authenticate,
  requireRole('provider'),
  markDispatched,
);

/**
 * POST /api/v1/orders/:id/deliver
 * Driver marks delivery complete — requires meter_photo_url.
 */
router.post(
  '/orders/:id/deliver',
  authenticate,
  requireRole('provider'),
  markDelivered,
);
