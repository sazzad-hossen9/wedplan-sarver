# WedPlan Server — Wedding Planning Platform API

Backend REST API for **WedPlan**, a role-based wedding planning platform connecting Customers, Wedding Vendors, and Administrators. Built with Express.js 5, MongoDB native driver, Better Auth JWKS/JWT verification (`jose`), Stripe Checkout & Webhooks, and server-side ImgBB image uploads.

## Links

- **Live Website:** `[LIVE_WEBSITE_URL — replace after Vercel deployment]`
- **Live API:** `[LIVE_API_URL — replace after Vercel deployment]`
- **Client Repository:** https://github.com/sazzad-hossen9/wedplan-client
- **Server Repository:** https://github.com/sazzad-hossen9/wedplan-server

## Important Features

- **JWT Authentication & Role Authorization (`jose` + Better Auth JWKS):** Verifies EdDSA/RS256 JWTs signed by Better Auth via `${BETTER_AUTH_URL}/api/auth/jwks`, enforces `401` on missing/invalid/expired tokens, `403` on unauthorized roles (`admin`, `vendor`, `customer`), and checks live `isBlocked` status in MongoDB on every protected request.
- **Wedding Services Management:** Vendor CRUD with strict ownership checks, server-enforced Free plan limit (maximum 3 active services; unlimited for Premium vendors), availability toggle, and public search, category/location filtering, and ascending/descending price sorting (only approved and active services visible publicly).
- **Booking Request Workflow:** Authenticated customer booking requests with server-side duplicate prevention, anti-self-booking and anti-admin-booking guards, customer pending-only cancellation, and one-time vendor accept/reject transitions.
- **Stripe Checkout & Verified Webhooks:** Vendor-only recurring Premium subscription Checkout Sessions (`$9.99/month`). Premium access is activated **exclusively** inside the raw-body signature-verified `/api/webhooks/stripe` handler (`checkout.session.completed`, `invoice.paid`, `invoice.payment_failed`, `customer.subscription.updated`, `customer.subscription.deleted`).
- **Admin Moderation & Monitoring:** User search/role filtering, instant block/unblock, service approval/rejection/status management/deletion, overview metrics, and strictly read-only transaction history.
- **Protected Profile Updates & Server-Side ImgBB Upload:** Profile endpoint rejects attempts to mutate `role`, `subscriptionPlan`, `subscriptionExpiresAt`, or `isBlocked`. File uploads validate MIME type and size on the server before forwarding to ImgBB.
- **Secure Admin Seeding:** Environment-driven `npm run seed:admin` script that creates/updates an admin user compatible with Better Auth scrypt credentials (never exposed via public registration).

## Technology Stack

- **Runtime:** Node.js (ESM)
- **Framework:** Express.js 5
- **Database:** MongoDB (official `mongodb` Node.js driver)
- **Authentication Verification:** `jose` (Remote JWKS + JWT verification integrated with Better Auth)
- **Payments:** Stripe (`stripe` SDK — Checkout Sessions + Webhooks)
- **File Uploads:** `multer` + ImgBB REST API (server-side)
- **Middleware:** `cors`, `dotenv`

## Database Collections

Uses the shared `wedplan` database alongside Better Auth's managed collections (`user`, `session`, `account`, `verification`, `jwks`) with three business collections:

- `services` — `vendorId`, `serviceName`, `category`, `description`, `price`, `location`, `images`, `status`, `isActive`, `createdAt`
- `bookings` — `serviceId`, `vendorId`, `customerId`, `eventDate`, `eventLocation`, `message`, `status`, `createdAt`
- `transactions` — `vendorId`, `plan`, `amount`, `currency`, `stripeSessionId`, `stripeSubscriptionId`, `status`, `createdAt`

## Environment Variables

Create a `.env` file in the server root (see `.env.example`). Never commit `.env` or secret values.

| Variable | Description |
|---|---|
| `PORT` | Local server port (default `5000`) |
| `DB_URI` | MongoDB connection string (same database as Better Auth client) |
| `DB_NAME` | MongoDB database name (default `wedplan`) |
| `CLIENT_URL` | Allowed frontend origin(s) for CORS and Stripe redirect URLs (comma-separated for multiple origins) |
| `BETTER_AUTH_URL` | Base URL where Better Auth serves `/api/auth/jwks` (defaults to `CLIENT_URL`) |
| `STRIPE_SECRET_KEY` | Stripe test/live secret key (`sk_test_...`) |
| `STRIPE_WEBHOOK_SECRET` | Stripe webhook signing secret (`whsec_...`) for `/api/webhooks/stripe` |
| `IMGBB_API_KEY` | Server-side ImgBB API key |
| `ADMIN_EMAIL` | Admin account email used by `npm run seed:admin` |
| `ADMIN_PASSWORD` | Admin account password used by `npm run seed:admin` (min 6 chars) |
| `SEED_USER_PASSWORD` | Demo vendor/customer password used by `npm run seed:demo` (min 6 chars) |

## Installation & Running Locally

```bash
# 1. Clone the repository
git clone https://github.com/sazzad-hossen9/wedplan-server.git
cd wedplan-server

# 2. Install dependencies
npm install

# 3. Copy .env.example to .env and fill in your credentials
cp .env.example .env

# 4. Seed the Admin account securely
npm run seed:admin

# 5. Start in development mode
npm run dev

# Or start in production mode
npm start
```

### Testing Stripe Webhooks Locally

```bash
stripe listen --forward-to localhost:5000/api/webhooks/stripe
```

Copy the printed `whsec_...` signing secret into `STRIPE_WEBHOOK_SECRET` in `.env`.

### Running API Integration Tests

```bash
npm test
```

## API Overview

| Method & Path | Access | Description |
|---|---|---|
| `GET /health` | Public | Health check and MongoDB ping |
| `GET /services` | Public | Approved & active services (`search`, `category`, `location`, `sort=price_asc\|price_desc`, `page`, `limit`) |
| `GET /services/categories` | Public | All 6 wedding categories with live counts |
| `GET /services/mine` | Vendor | Vendor's own services (all statuses) |
| `GET /services/:id` | Public (if approved & active) / Owner / Admin | Service details |
| `POST /services` | Vendor | Create service (default `pending`, Free plan max 3 active) |
| `PATCH /services/:id` | Vendor (Owner) | Update own service |
| `PATCH /services/:id/availability` | Vendor (Owner) | Toggle active/paused availability |
| `DELETE /services/:id` | Vendor (Owner) | Delete own service |
| `POST /bookings` | Customer | Submit booking request |
| `GET /bookings/customer` | Customer | List own bookings |
| `PATCH /bookings/:id/cancel` | Customer (Owner) | Cancel pending booking |
| `GET /bookings/vendor` | Vendor | List booking requests for own services |
| `PATCH /bookings/:id/status` | Vendor (Owner) | Accept or reject pending booking (one-time) |
| `GET /users/me` | Authenticated | Get live profile |
| `PATCH /users/me` | Authenticated | Update editable profile fields only |
| `GET /stats/{vendor,customer,admin}` | Role-scoped | Dashboard overview statistics |
| `GET /admin/users` & `PATCH /admin/users/:id/block` | Admin | Manage and block/unblock users |
| `GET /admin/services`, `PATCH /admin/services/:id/status`, `DELETE /admin/services/:id` | Admin | Moderate services |
| `GET /admin/transactions` | Admin | Read-only platform payment records |
| `POST /upload` & `POST /upload/avatar` | Authenticated / Public | Server-side ImgBB image upload |
| `POST /payments/create-checkout-session` | Vendor | Create Stripe Checkout subscription session |
| `GET /payments/subscription` & `GET /payments/session/:sessionId` | Vendor | Read-only subscription & webhook confirmation status |
| `POST /payments/cancel-subscription` | Vendor | Cancel subscription at period end |
| `POST /api/webhooks/stripe` | Stripe Signature | Verified raw-body webhook handler |

## Deployment (Vercel)

Configured via `vercel.json` routing all requests to `src/index.js`. Set all environment variables above in Vercel Project Settings, configure `CLIENT_URL` and `BETTER_AUTH_URL` to your deployed frontend URL, and register `https://<your-api-domain>/api/webhooks/stripe` in the Stripe Dashboard with its production signing secret.

