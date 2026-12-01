# Arvan Cloud Capacity Allocation — Backend

The backend core of a cloud resource-capacity management system: customers view advisory availability, submit capacity requests, and drive them through a lifecycle (confirm / cancel / expiry) without the system ever over-allocating. Built for the [Arvan Cloud Capacity Allocation Challenge](docs/README.md) — a NestJS modular monolith over PostgreSQL, where the database is the authoritative capacity arbiter and every allocation decision is explainable and concurrency-safe.

**Status:** implemented surface — 9 REST endpoints under `/v1`, six-gate allocation, idempotent submits, cross-customer isolation, worker-based expiry, reconciliation CLI. No GUI, no real provisioning (challenge scope).

## Quickstart

Requires Docker and Node 24 with pnpm (or just Docker for the database and pnpm for the app).

```bash
docker compose up -d postgres   # Postgres 17 + the empty test database
cp .env.example .env            # connection strings and knobs (dev defaults work)
pnpm install
pnpm migrate                    # apply committed migrations
pnpm seed                       # idempotent reference data (regions, products, quotas, dev customers)
pnpm dev                        # http://127.0.0.1:3000 — Scalar API reference at /docs
```

Health and readiness: `GET /healthz`, `GET /readyz` (database round-trip).

## A 60-second tour with curl

```bash
# 1. What can I buy, and how much is left? (advisory view — tehran's ip pool is scarce: 5)
curl -s -H "Authorization: Bearer dev-token-alice" "http://127.0.0.1:3000/v1/capacity?region=tehran"

# 2. Submit a request: 2 × VM Small (idempotency key is required)
curl -s -X POST -H "Authorization: Bearer dev-token-alice" -H "Idempotency-Key: my-first-request" \
	-H "Content-Type: application/json" -d '{"productSku":"vm-s","regionCode":"tehran","quantity":2}' \
	http://127.0.0.1:3000/v1/requests
# → 201, data.status "RESERVED" with an expiry — or data.status "REJECTED" with a reasonCode

# 3. Track it, then confirm it (replaces the held reservation with a firm allocation)
curl -s -H "Authorization: Bearer dev-token-alice" http://127.0.0.1:3000/v1/requests/<id>
curl -s -X POST -H "Authorization: Bearer dev-token-alice" http://127.0.0.1:3000/v1/requests/<id>/confirm

# 4. The capacity view moved: reserved became allocated
curl -s -H "Authorization: Bearer dev-token-alice" "http://127.0.0.1:3000/v1/capacity?region=tehran"

# 5. Cancel a second request, list the history (cursor mode for pollers, offset mode for panels)
curl -s -X POST -H "Authorization: Bearer dev-token-bob" -H "Idempotency-Key: bobs-order" \
	-H "Content-Type: application/json" -d '{"productSku":"vm-s","regionCode":"tehran","quantity":1}' \
	http://127.0.0.1:3000/v1/requests
curl -s -H "Authorization: Bearer dev-token-bob" "http://127.0.0.1:3000/v1/requests?limit=10&offset=0"
curl -s -X POST -H "Authorization: Bearer dev-token-bob" http://127.0.0.1:3000/v1/requests/<id>/cancel

# 6. The full timeline of every request is append-only and explainable
curl -s -H "Authorization: Bearer dev-token-alice" http://127.0.0.1:3000/v1/requests/<id>/events
```

## Dev API tokens

Authentication is a documented stand-in: `Authorization: Bearer <token>`, SHA-256-hashed and looked up by the contracts module. Production identity must come from a trusted authentication context (AGENTS.md §10).

| Token | Customer | Notes |
|---|---|---|
| `dev-token-alice` | Alice | vm-s/vm-m/block-storage/public-ip quotas |
| `dev-token-bob` | Bob | smaller ceilings |
| `dev-token-carol` | Carol | deliberately has **no** `vm-m` quota row — ordering `vm-m` → 201 `REJECTED` with `NO_QUOTA_ROW` |

## Toolbox

| Tool | Where | What |
|---|---|---|
| API reference | `GET /docs` | Scalar UI over the generated OpenAPI document — assets load from `cdn.jsdelivr.net`, so rendering needs internet; the raw spec at `GET /docs-json` is offline-safe |
| Health / readiness | `GET /healthz`, `GET /readyz` | liveness; readiness does a `SELECT 1` against Postgres |
| Metrics | `GET /metrics` | Prometheus text format (request counts/durations, sweep cycles) |
| Logs | `logs/app-logs.jsonl` | pino JSON lines, daily rotation, 14-day retention (`LOG_*` env knobs) |
| Reconcile | `pnpm reconcile` | drift check: derived capacity/quota counters vs source records; exits non-zero on drift |
| Tests | `pnpm test` | unit + integration + e2e (see below) |

## Repository map

```
src/
├── app/         # feature modules (catalog, capacity, contracts, requests, expiry-worker, ops)
├── lib/         # app-agnostic: envelope, validation, logger, metrics, prisma
├── configs/     # validated configuration factories
├── i18n/        # en + fa message catalogs
└── types/       # shared types
docs/            # domain language, design docs, ADRs, testing strategy — start at docs/README.md
plans/           # execution plans (001–008)
prisma/          # schema, migrations, seed
test/            # integration (real Postgres) and e2e (supertest over the real app)
```

## Tests

```bash
pnpm test:unit        # unit suite with coverage — gate: ≥90% lines AND branches
pnpm test:int         # integration: transactions, races, recovery — real Postgres (TEST_DATABASE_URL)
pnpm test:e2e         # supertest over the booted app: journeys, error surface, OpenAPI spec
pnpm lint             # eslint (convention guardrails included)
pnpm typecheck        # tsc --noEmit
```

Integration and e2e need `TEST_DATABASE_URL` (see `.env.example`; the compose stack creates the `capacity_test` database).
