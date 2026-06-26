// =============================================================================
// Warraa — Shared TypeScript Types
// =============================================================================

export type UserRole = 'customer' | 'provider' | 'admin';

export type OrderStatus =
  | 'pending'
  | 'assigned'
  | 'dispatched'
  | 'delivered'
  | 'confirmed'
  | 'disputed';

export type TransactionStatus =
  | 'pending'
  | 'secured'
  | 'success'
  | 'failed'
  | 'disputed';

export type PaymentGateway = 'cellmoni' | 'mycash';

// ─── Database row shapes ─────────────────────────────────────────────────────

export interface UserRow {
  id: string;
  role: UserRole;
  full_name: string;
  phone_number: string;
  email: string | null;
  password_hash: string;
  is_verified: boolean;
  is_active: boolean;
  fcm_token: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface WaterOrderRow {
  id: string;
  customer_id: string;
  driver_id: string | null;
  status: OrderStatus;
  volume_requested_l: number;
  delivery_point: string;           // WKT / PostGIS geometry
  assigned_at: Date | null;
  dispatched_at: Date | null;
  delivered_at: Date | null;
  confirmed_at: Date | null;
  meter_photo_url: string | null;
  driver_notes: string | null;
  dispute_reason: string | null;
  dispute_raised_at: Date | null;
  resolved_by: string | null;
  resolved_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface TransactionRow {
  id: string;
  order_id: string;
  customer_id: string;
  driver_id: string | null;
  amount: string;                   // pg returns numeric as string
  platform_fee: string | null;
  driver_payout: string | null;
  payment_gateway: PaymentGateway;
  gateway_reference: string | null;
  status: TransactionStatus;
  webhook_payload: Record<string, unknown> | null;
  webhook_received_at: Date | null;
  released_by: string | null;
  released_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface DriverOnDutyRow {
  id: string;
  driver_id: string;
  location: string;                 // PostGIS geometry
  heading_deg: number | null;
  speed_kmh: string | null;
  is_available: boolean;
  last_seen_at: Date;
  created_at: Date;
}

// ─── Dispatch types ───────────────────────────────────────────────────────────

export interface NearbyDriver {
  driver_id: string;
  full_name: string;
  phone_number: string;
  fcm_token: string | null;
  distance_m: number;               // metres from customer
}

export interface DispatchJob {
  jobId: string;                    // order UUID
  orderId: string;
  driverQueue: string[];            // ordered driver_ids, closest first
  currentIndex: number;
  customerId: string;
  deliveryLng: number;
  deliveryLat: number;
}

// ─── Webhook payloads ─────────────────────────────────────────────────────────

export interface CellMoniWebhookPayload {
  event: 'payment.success' | 'payment.failed';
  transaction_id: string;
  msisdn: string;                   // customer phone
  amount: number;
  currency: 'PGK';
  timestamp: string;
  metadata: {
    order_id: string;
  };
}

export interface MyCashWebhookPayload {
  status: 'SUCCESS' | 'FAILED';
  ref_no: string;
  phone: string;
  value: number;
  ccy: 'PGK';
  ts: string;
  ext_ref: string;                  // order_id stored here
}

// ─── API response shapes ──────────────────────────────────────────────────────

export interface ApiSuccess<T = unknown> {
  success: true;
  data: T;
}

export interface ApiError {
  success: false;
  error: string;
  code?: string;
}

export type ApiResponse<T = unknown> = ApiSuccess<T> | ApiError;

// ─── Auth / JWT ───────────────────────────────────────────────────────────────

export interface JwtPayload {
  sub: string;      // user id
  role: UserRole;
  iat: number;
  exp: number;
}

export interface AuthenticatedRequest extends Express.Request {
  user: JwtPayload;
}
