# 🚰 Warraa — Infrastructure-as-a-Service Water Delivery Platform
### Port Moresby, Papua New Guinea

> Connecting households with critical water needs to independent water-cart drivers via a mobile-first, escrow-protected marketplace.

---

## Repository Structure

```
warraa/
├── backend/                         # Node.js / Express / TypeScript API
│   └── src/
│       ├── app.ts                   # Express bootstrap & error handling
│       ├── routes.ts                # All API routes + auth middleware
│       ├── config/
│       │   ├── db.ts                # PostgreSQL pool + Redis clients
│       │   └── schema.sql           # Full PostGIS database schema
│       ├── types/
│       │   └── index.ts             # Shared TypeScript interfaces
│       ├── orders/
│       │   └── order_controller.ts  # ★ PostGIS dispatch + BullMQ cascade
│       └── payments/
│           └── payment_controller.ts # ★ Webhook handler + escrow release
│
└── mobile/                          # React Native / Expo (TypeScript)
    └── src/
        ├── navigation/
        │   └── RootNavigation.tsx   # Role-based module router
        ├── services/
        │   └── api.ts               # Typed API service layer
        └── modules/
            ├── customer/
            │   └── screens/
            │       └── OrderScreen.tsx          # Volume select + escrow UI + map
            ├── provider/
            │   └── screens/
            │       └── DriverDashboardScreen.tsx # Job cards + camera delivery gate
            └── admin/
                └── screens/
                    └── AdminDashboardScreen.tsx  # Metrics + dispute overrides
```

---

## Key Architecture Decisions

### 1. PostGIS Radial Dispatch (`order_controller.ts`)

When a payment webhook locks escrow, `initiateDispatch()` fires a PostGIS query:

```sql
ST_DWithin(location::geography, ST_SetSRID(ST_MakePoint($lng, $lat), 4326)::geography, 5000)
```

This returns up to 20 available drivers **ordered by ST_Distance** (metres, using the `::geography` cast for accurate spherical distance). The result is a sorted `driverQueue[]` array.

### 2. BullMQ 60-Second Cascade

```
Order created → lockEscrowAndDispatch()
  → dispatchQueue.add('initial-offer', { driverQueue, currentIndex: 0 })
    → Worker fires: sets Redis TTL lock (60s) + notifies Driver[0] via FCM
      → Schedules cascade job with delay: 60_000ms
        → If Driver[0] didn't DELETE the lock key via /accept → cascade to Driver[1]
          → Repeat until accepted or queue exhausted
```

The driver's `POST /orders/:id/accept` atomically checks and deletes the Redis lock key. If the key has already expired (60s passed), the endpoint returns `409 LOCK_EXPIRED`.

### 3. Escrow Lifecycle

```
Customer places order  → water_orders: (created)
Customer pays via mobile money
  → CellMoni/MyCash webhook → POST /api/v1/payments/webhook
    → transactions.status: pending → secured
    → Dispatch loop starts

Driver accepts → order: assigned
Driver departs → order: dispatched
Driver delivers (+ meter photo) → order: delivered
Customer confirms → POST /api/v1/orders/:id/release
  → platform_fee calculated (8%)
  → driver_payout = amount - platform_fee
  → transactions.status: success
  → issuePayout() → mobile money disbursement
  → order: confirmed
```

### 4. Frontend Module Separation

| Module   | Screen             | Key Features                                                              |
|----------|--------------------|---------------------------------------------------------------------------|
| Customer | `OrderScreen`      | Volume selector (gallons/litres/PGK), escrow lock badge, MapView tracking |
| Provider | `DriverDashboard`  | Real-time job cards, bounty payout amount, **camera meter photo gate**    |
| Admin    | `AdminDashboard`   | Metrics grid (escrow, disbursements, disputes), one-tap dispute overrides |

---

## Environment Variables

### Backend (`.env`)
```env
NODE_ENV=production
PORT=4000
PG_HOST=localhost
PG_PORT=5432
PG_DATABASE=warraa
PG_USER=warraa_app
PG_PASSWORD=your_pg_password
REDIS_URL=redis://localhost:6379
JWT_SECRET=your_jwt_secret_min_32_chars
CELLMONI_WEBHOOK_SECRET=your_cellmoni_hmac_secret
MYCASH_WEBHOOK_SECRET=your_mycash_hmac_secret
CORS_ORIGINS=https://warraa.com.pg
```

### Mobile (`app.config.ts` / `.env`)
```env
EXPO_PUBLIC_API_URL=https://api.warraa.com.pg/api/v1
```

---

## Database Setup

```bash
# 1. Create database + enable PostGIS
psql -U postgres -c "CREATE DATABASE warraa;"
psql -U postgres -d warraa -c "CREATE EXTENSION IF NOT EXISTS postgis;"
psql -U postgres -d warraa -c "CREATE EXTENSION IF NOT EXISTS \"uuid-ossp\";"

# 2. Run schema
psql -U warraa_app -d warraa -f backend/src/config/schema.sql

# 3. Verify spatial index
psql -d warraa -c "\d drivers_on_duty"
```

---

## API Reference

| Method | Route                            | Auth     | Description                             |
|--------|----------------------------------|----------|-----------------------------------------|
| POST   | `/api/v1/payments/webhook`       | HMAC sig | CellMoni / MyCash deposit confirmation  |
| POST   | `/api/v1/orders`                 | customer | Create a new water order                |
| GET    | `/api/v1/orders`                 | any      | List orders (scoped by role)            |
| GET    | `/api/v1/orders/:id`             | any      | Get order + transaction detail          |
| POST   | `/api/v1/orders/:id/accept`      | provider | Accept job within 60-second window      |
| POST   | `/api/v1/orders/:id/dispatch`    | provider | Mark en-route                           |
| POST   | `/api/v1/orders/:id/deliver`     | provider | Mark delivered (requires meter photo)   |
| POST   | `/api/v1/orders/:id/release`     | cust/adm | Release escrow → trigger driver payout  |
| POST   | `/api/v1/orders/:id/refund`      | admin    | Refund customer (dispute resolution)    |

---

## Production Checklist

- [ ] Replace `issuePayout()` stub with real CellMoni Business Pay / MyCash B2C SDK
- [ ] Replace `notifyDriver()` FCM stub with Firebase Admin SDK
- [ ] Implement S3/Cloudflare R2 upload for meter photos before `markDelivered()`
- [ ] Add rate limiting (e.g. `express-rate-limit`) to webhook + auth endpoints
- [ ] Enable Redis keyspace notifications: `CONFIG SET notify-keyspace-events Ex`
- [ ] Set up PostGIS read replica for spatial queries under load
- [ ] Add driver heartbeat endpoint: `PATCH /api/v1/drivers/location` (upserts `drivers_on_duty`)
- [ ] Implement WebSocket (Socket.io) for real-time driver location push to customer map
