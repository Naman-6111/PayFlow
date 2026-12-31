# PayFlow — Intelligent Payment & Fraud Detection Platform

Full-stack payment infrastructure with **Stripe Checkout + webhooks**, **idempotent payment workflows**, and an **ML fraud-risk model** that scores every transaction before money moves.

```
client/ (React + Vite) ──► server/ (Express + MongoDB) ──► Stripe (Checkout / refunds / webhooks)
                                │
                                └──► ml-service/ (Flask + scikit-learn) ── risk_score ──► approve / review / block
```

## What it does

- **Payments** — Stripe Checkout sessions, payment-intent tracking, full & partial refunds, transaction ledger with status history.
- **Webhooks** — raw-body signature verification (`express.raw` mounted before `express.json`), handling `checkout.session.completed`, `payment_intent.*`, `charge.refunded`, disputes.
- **Idempotency** — `Idempotency-Key` header/body + unique index: a retried checkout returns the original transaction instead of double-charging.
- **Fraud risk scoring** — features engineered from live account history (velocity, amount-vs-average, failed attempts, time since last txn, hour, device, international). A trained classifier (best of Logistic Regression vs Random Forest by ROC-AUC) scores each payment:
  - `< 0.30` low → proceeds automatically
  - `0.30–0.80` medium → held as `requires_review`, decided by an admin on the Risk Desk
  - `≥ 0.80` high → **blocked before checkout**, logged as `flagged`
- **Resilience** — no Mongo running? The API falls back to an in-memory store. No Stripe keys? It runs in *mock mode* (simulated checkout + mock webhook confirm). ML service down? Node falls back to a heuristic scorer with identical feature logic.
- **Roles** — customers manage their own ledger & refunds; admins get volume stats, status charts and the review queue.

## Quick start (3 terminals)

```bash
# 1) ML service — trains itself on first boot if model.pkl is missing
pip install -r ml-service/requirements.txt
python ml-service/train.py          # optional: explicit training (prints ROC-AUC)
python ml-service/app.py            # http://127.0.0.1:8001

# 2) API
cd server && cp .env.example .env   # optional: add Stripe test keys + MONGO_URI
npm install && npm start            # http://localhost:5000

# 3) Frontend
cd client && npm install && npm run dev   # http://localhost:5173
```

Or with Docker (Mongo + ML + API): `docker compose up --build` (frontend still runs via `npm run dev`).

**Demo accounts** (auto-seeded on first server start):
`demo@payflow.dev / Demo@123` (customer) · `admin@payflow.dev / Admin@123` (admin, Risk Desk)

## Stripe test mode

1. Copy keys from https://dashboard.stripe.com/test/apikeys into `server/.env`: `STRIPE_SECRET_KEY`, and `STRIPE_WEBHOOK_SECRET` from `stripe listen --forward-to localhost:5000/api/webhooks/stripe`.
2. Restart the server — checkout now redirects to real Stripe Checkout. Use test card `4242 4242 4242 4242`, any future date/CVC.
3. Leave the keys blank to run the built-in mock flow instead (zero setup).

## ML details

- `ml-service/train.py` generates 30k synthetic transactions with planted fraud patterns, compares models, saves the winner to `model.pkl` and metrics to `metrics.json`. Train on your own data: `python train.py 30000 your.csv` (needs the feature columns in `features.py` + a `label` column).
- `ml-service/features.py` and `server/src/utils.js#buildFeatures` are mirrors — keep them in sync if you add features.
- `POST /score` accepts the engineered feature dict (as sent by Node) or raw fields. Try the “Check fraud risk” button in the store to see scores jump when you tick *New device* + *International* on a big cart after several quick attempts.

## API map

| Method | Route | Auth | Purpose |
|---|---|---|---|
| POST | `/api/auth/register` · `/login` | – | JWT auth |
| GET | `/api/products` | – | Store catalogue (seeded) |
| POST | `/api/risk/score` | user | Live risk preview for a cart |
| POST | `/api/payments/create-checkout` | user | Idempotent checkout; risk-gated |
| POST | `/api/payments/mock-confirm/:id` | user | Mock-mode webhook simulation |
| GET | `/api/transactions` | user | Own ledger (admin: all) |
| POST | `/api/transactions/:id/refund` | owner/admin | Full/partial refund |
| GET | `/api/admin/stats` · `/review-queue` | admin | Risk Desk data |
| PATCH | `/api/admin/transactions/:id/review` | admin | Approve/reject held payments |
| POST | `/api/webhooks/stripe` | signature | Stripe events (raw body) |

Env tunables: `RISK_BLOCK_THRESHOLD` (0.80), `RISK_REVIEW_THRESHOLD` (0.30).

## Going to production (real deployment)

The UI is dark-first with a light-mode toggle (top of the sidebar, remembered between visits). For a real deployment:

1. Set `NODE_ENV=production` in `server/.env`. The API then **requires** `MONGO_URI`, a 32+ character `JWT_SECRET`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and an https `CLIENT_URL` — it refuses to start without them, and the mock checkout / in-memory store / demo seeding are disabled.
2. Security basics are on by default: `helmet` headers, rate limiting (stricter on `/api/auth`), 100kb JSON limit, prices always taken from the catalogue (never the request), and friendly error messages that don't leak internals.
3. The ML service and API are containerised (`docker compose up --build`); put the React build behind your domain and point `CLIENT_URL` at it. Set `TRUST_PROXY=true` if you run behind nginx/Cloudflare so rate limiting sees real client IPs.

## Resume bullet (use this)

> **PayFlow — Intelligent Payment & Fraud Detection Platform** · MERN, Stripe, Python/scikit-learn. Built a full-stack payment platform integrating Stripe Checkout and signed webhooks for payment/refund lifecycle tracking; engineered an ML risk-scoring service (Random Forest vs Logistic Regression, ROC-AUC–selected) over velocity/amount-anomaly/device features to auto-approve, hold-for-review, or block transactions; implemented idempotent checkout (Idempotency-Key + unique index) and a MongoDB-backed ledger with an admin review queue — with graceful fallbacks (in-memory store, mock-Stripe mode, heuristic scorer) so the system demos end-to-end with zero external accounts.
"# PayFlow" 
