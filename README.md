# Store Analytics Dashboard

Real-time, multi-tenant analytics dashboard for eCommerce stores built with NestJS + PostgreSQL + Redis + Next.js.

## Setup Instructions

### Option A: Docker (Recommended)

```bash
git clone <repo-url>
cd amboras-assignment
cp .env.example .env
docker compose up --build
```

`docker-compose.yml` sets `ALLOW_UNSECURED_INGEST_IN_DEV=true` for the backend service, so the default local demo flow can ingest events without manually configuring an ingest key.

Apps:
- Frontend: [http://localhost:3000](http://localhost:3000)
- Backend: [http://localhost:4000](http://localhost:4000)

### Option B: Manual Run

Prerequisites:
- Node 20+
- PostgreSQL 14+
- Redis 7+ (required for async ingestion pipeline)

```bash
# DB
createdb amboras_analytics
psql amboras_analytics < backend/src/database/schema.sql

# Backend
cd backend
cp .env.example .env
# Either set INTERNAL_INGEST_API_KEY=<your-key> and send x-ingest-key,
# or set ALLOW_UNSECURED_INGEST_IN_DEV=true for local-only development.
npm install
npm run start:dev

# Worker (new terminal)
cd backend
npm run start:worker:dev

# Frontend (new terminal)
cd frontend
cp .env.local.example .env.local
npm install
npm run dev
```

## How To Demo In 3 Minutes

1. Start services with Docker:
```bash
docker compose up --build
```

2. Connectivity Proof (before product demo):
```bash
curl -s http://localhost:4000/api/v1/health/ready
curl -s http://localhost:4010/health/ready
docker compose exec redis redis-cli PING
docker compose exec postgres psql -U postgres -d amboras_analytics -c "SELECT 1;"
```
Expected healthy output:
- API and worker readiness JSON should report ready/ok status.
- Redis should return `PONG`.
- Postgres query should return one row for `SELECT 1`.

3. Generate traffic for one store:
```bash
cd backend
node scripts/simulate-events.js --store store_alpha --rate 200 --duration 60
```

4. Open [http://localhost:3000](http://localhost:3000), sign in as `store_alpha`, and show:
- Revenue cards (today/week/month)
- Conversion rate + total events by type
- Revenue trend, event mix chart, top-products chart
- Recent activity updating in real-time

5. Optional: click `Simulate Traffic` button in the dashboard to show live updates without refreshing.

## API

### Auth
- `GET /api/v1/auth/stores`
- `POST /api/v1/auth/demo-login`

### Events (ingestion)
- `POST /api/v1/events`
- `POST /api/v1/events/batch`
- `POST /api/v1/events/simulate`

`/api/v1/events` and `/api/v1/events/batch` are asynchronous and return `202 Accepted` with:
- `accepted` (count enqueued)
- `requestId` (trace ID for the enqueue request)

Ingestion requires `x-ingest-key` that matches `INTERNAL_INGEST_API_KEY`.
For local-only demos, you can bypass this by setting:
- `ALLOW_UNSECURED_INGEST_IN_DEV=true`
- `NODE_ENV` to any non-production value

Docker note: the provided `docker-compose.yml` already enables this development override for the backend service.
On-screen walkthrough cue: open this API section while narrating that `INTERNAL_INGEST_API_KEY` is the secure default and `ALLOW_UNSECURED_INGEST_IN_DEV` is local-demo-only.

### Analytics (Bearer token required)
- `GET /api/v1/analytics/overview?from=YYYY-MM-DD&to=YYYY-MM-DD`
- `GET /api/v1/analytics/top-products?from=YYYY-MM-DD&to=YYYY-MM-DD&limit=10`
- `GET /api/v1/analytics/recent-activity?from=YYYY-MM-DD&to=YYYY-MM-DD&limit=20`

### Health
- API readiness: `GET /api/v1/health/ready`
- Worker readiness: `GET /health/ready` (worker service port, default `4010`)

### `overview` response additions

`GET /api/v1/analytics/overview` now includes:
- `eventsByType` (`page_view`, `add_to_cart`, `remove_from_cart`, `checkout_started`, `purchase`)
- `totalEvents`
- `dailySeries` (for charting)
- `selectedWindow` (range-bound metrics and conversion for active filter)
- `live` (`dashboardSessions`, `storeActivity5m`)
- `detailMetrics` (funnel and unit-economics rates)
- Existing `today`, `week`, `month`, `conversionRate`, and `liveVisitors` are preserved.

## Architecture Decisions

### Data Aggregation Strategy
- **Decision:** Queue-backed asynchronous aggregation with Redis Streams + worker micro-batches.
- **What it means:** API ingestion only validates/enqueues; worker performs transactional write path (raw events + `daily_metrics` + `product_daily_metrics` + `minute_metrics` + watermark bump).
- **Why:** Keeps API latency stable during traffic spikes while preserving idempotent, durable aggregation.
- **Trade-offs:** Eventual consistency (target 1-3s) and more operational moving parts.

### Idempotency And Correctness
- **Decision:** Aggregate updates happen only for rows that were actually inserted into `events`.
- **Why:** Prevents duplicate deliveries from inflating revenue/purchases.
- **Trade-offs:** Slightly more SQL complexity in ingestion path, but significantly better metric correctness.

### Real-time vs Batch Processing
- **Decision:** Hybrid UX model:
  - WebSocket push for recent activity/live visitor count
  - SWR polling revalidation for resilience
  - Set-based SQL for batch ingestion endpoint
- **Why:** Real-time feel without relying only on sockets; robust if socket disconnects.
- **Trade-offs:** Duplicate handling/merge logic on client and more moving parts than polling-only.

### Frontend Data Fetching
- **Decision:** Client-side SWR with per-widget keys + auth tokenized fetcher.
- **Why:** Isolated loading/error states per panel and simple revalidation model.
- **Trade-offs:** More client logic than pure server components, but better real-time UX control.

### Performance Optimizations
- Read path uses pre-aggregated tables (`daily_metrics`, `product_daily_metrics`).
- Rolling 5-minute live activity reads from `minute_metrics` (no hot-path scans on raw `events`).
- Index-backed query patterns on store/date and top-product access paths.
- Redis/in-memory cache for `overview` and `top-products`.
- Store-level watermark invalidation (`store_analytics_watermarks`) keeps cache-key version checks O(1).
- Single-flight deduping prevents cache stampede when multiple requests miss the same key.
- Ingestion worker uses Redis Streams consumer groups and micro-batches (`1000` max or `100ms` block) for high throughput.
- Retry + DLQ streams (`events:retry`, `events:dlq`) handle transient and poison failures.
- Worker queue-lag and DLQ-depth alarms are emitted through structured logs.
- Configurable DB pool and timeout guardrails (`DB_POOL_MAX`, `DB_QUERY_TIMEOUT_MS`, etc.) protect latency under load.
- Input guardrails (`limit`, date-window max) cap pathological expensive queries.

## Validation, Security, And Tenancy

- Tenant scope is derived from signed auth token claim (`store_id`), not query params.
- Unknown analytics query params are blocked by global DTO validation (`forbidNonWhitelisted`).
- Strict date and limit validation on analytics endpoints.
- Ingestion endpoints are locked unless `INTERNAL_INGEST_API_KEY` is set, with an explicit non-production override flag for local demos.

## Tests & Verification

### Backend Unit Tests

```bash
cd backend
npm run test:unit
```

Covers:
- Date range normalization and max-window guards
- Token sign/verify + expiry + tamper rejection

### Backend Integration Tests

```bash
cd backend
npm run test:integration
```

Covers:
- Auth required on analytics
- Tenant isolation behavior (strict 400 or safe ignore)
- Validation errors (bad limits/dates/ranges)
- Contract shape for analytics endpoints
- Idempotency (duplicate event does not double-count aggregates)

### Frontend Smoke

```bash
cd frontend
npm run test:smoke
```

Covers:
- Frontend app shell renders
- Next.js rewrite proxy reaches backend
- Auth + analytics request path via frontend works

## Benchmarking

Run overview benchmark:

```bash
cd backend
npm run benchmark:overview
```

JSON mode:

```bash
cd backend
OUTPUT_MODE=json npm run benchmark:overview
```

Run high-scale ingest benchmark (real API traffic to `/api/v1/events/batch`):

```bash
docker compose up --build --scale worker=2
cd backend
npm run benchmark:ingest
```

Quick and soak variants:

```bash
cd backend
npm run benchmark:ingest:quick
npm run benchmark:ingest:soak
```

Advanced CLI example:

```bash
cd backend
node scripts/benchmark-ingest.js \
  --api-base http://localhost:4000 \
  --worker-health-url http://localhost:4010/health/ready \
  --redis-url redis://localhost:6379 \
  --events-per-min 10000 \
  --duration-sec 900 \
  --batch-size 100 \
  --producers 8 \
  --stores store_alpha,store_beta,store_gamma \
  --seed-days 0 \
  --sample-interval-ms 5000
```

Benchmark output:
- JSON report at `/tmp/amboras-ingest-report.json`
- stdout summary with explicit SLO pass/fail lines

How to interpret lag and DLQ:
- `events:ingest + events:retry` should peak during load and trend down near test end.
- `events:dlq` should stay at `0` in healthy runs.
- If lag remains high, scale workers (`--scale worker=2` or more) and rerun.

Summary output includes:
- `requests.total`
- `latencyMs.p50`
- `latencyMs.p95`
- `latencyMs.p99`

Latest local sample (March 28, 2026; Docker, MacBook dev env):
- `requests.averagePerSec`: ~4837 req/s
- `latencyMs.p50`: 9 ms
- `latencyMs.p95`: 19 ms
- `latencyMs.p99`: 28 ms

## Known Limitations

1. Demo auth is assignment-focused HMAC tokening; production should use JWT/OIDC + key rotation.
2. Ingestion is eventually consistent (typically 1-3s) because writes are async via queue + worker.
3. Currency conversion is not implemented; mixed currencies are summed as-is.
4. Event partitions are manually created in SQL (not automated lifecycle management).
5. Frontend smoke is request-level; no full browser E2E suite in this repo.

## What I'd Improve With More Time

1. Add true delayed retry scheduler + dead-letter replay tooling (admin endpoints/runbook).
2. Automated partition management and retention policies.
3. Browser E2E suite (Playwright) for full login and dashboard interactions.
4. Drill-down dimensions (channel, device, campaign) and multi-store comparison.
5. Production auth stack with issuer/audience checks and key rotation.

## Submission Readiness (Non-video)

- [x] Code runs locally via Docker and manual setup paths
- [x] Required repo structure present (`backend/`, `frontend/`, `README.md`, `.env.example`)
- [x] README includes architecture decisions, trade-offs, limitations, and improvements
- [x] `.env.example` documents required environment variables
- [x] No sensitive keys/tokens committed in this repository
- [x] Video walkthrough link verified from a fresh browser session

## Video Walkthrough

- Loom link:  
  `https://www.loom.com/share/7e7a2d6420a84ff8bf38f8e287e74889`

### Recording Checklist

1. Demo login and dashboard overview.
2. Show traffic simulation and real-time activity updates.
3. Walk through ingestion idempotency + pre-aggregation logic.
4. Explain major trade-offs and what you would scale next.

## Time Spent

~3.5 hours core assignment implementation.
