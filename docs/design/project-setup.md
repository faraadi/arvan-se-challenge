# Project Setup & Tooling

How the project runs — for humans and agents. The tooling and style contract is recorded in [ADR 0017](../decisions/0017-project-tooling-and-style.md); this page keeps the operational detail.

## Runtime and package management

- **Node.js 24** — pinned everywhere: `.nvmrc` (`24`), `engines.node` in `package.json`, CI on 24.
- **pnpm via corepack** — `packageManager` field pinned in `package.json`; lockfile committed; pnpm scripts are the single runner (no Makefile).
- **Prisma client** is generated on `postinstall`; configuration follows the owner's pinned pattern (2026-11-30): one `*.config.ts` file per concern with a `registerAs` namespace reading `process.env` inline — defaults inline (`parseInt(...) || default`, `??`), types via `ConfigType`; the required `DATABASE_URL` is checked in its own factory, so a missing value fails startup. No separate validation module.

## Code style

ESLint owns formatting — no Prettier. `@stylistic/eslint-plugin`: **tabs (width 4)**, **single quotes**, **semicolons not required** (`semi: 'never'`). `typescript-eslint` strict on top of TypeScript `strict` + `noUncheckedIndexedAccess`. husky + lint-staged run ESLint on changed files at commit; commitlint enforces conventional commits.

## Migrations and seeding

Migrations run as a **separate step, never inside an application instance** — a migration job/container runs once, to completion, before instances start (compose: a one-shot `migrate` service the app depends on via `service_completed_successfully`; the Kubernetes equivalent — a Job or initContainer — is noted in the scaling discussion).

- **Author-time (development):** `pnpm prisma migrate dev --create-only --name <name>` — generates the migration SQL for review; the SQL is edited at this step for what Prisma cannot express (native enums, CHECK constraints, the partial index) and committed.
- **Runtime (local and production, identical):** `pnpm prisma migrate deploy` — applies committed migrations; no drift detection, no interactive prompts.
- **Seed:** an idempotent, `upsert`-based script executed by the migration job *after* `migrate deploy` — safe to re-run on every deploy. Shared by dev, docker startup, and test fixtures.
- **Seed contents:** regions, the six resources, a catalog mixing divisible and discrete products with bundles, offerings, capacity pools **including one deliberately scarce pool**, and customers with dev API keys — hashes computed at seed time, raw dev tokens documented in the README.

## Docker

- **Multi-stage build**: builder stage (pnpm install, prisma generate, build) → runtime stage on the official **`node:24-alpine` from Docker Hub** (owner revision, 2026-11-30 #2 — supersedes the Arvan-mirror default), running as a non-root user with only production dependencies and `dist`.
- **`docker-compose.yml`**: `postgres` (healthcheck `pg_isready`), one-shot `migrate` (deploy + seed), `app` (depends on the migration job completing successfully and postgres being healthy; its own start is healthcheck-gated against `/healthz`).
- **One env-driven postgres service** hosts both databases: an init script creates the test database on first start; integration and e2e suites point at it via `TEST_DATABASE_URL` on the host-mapped port (`POSTGRES_PORT`, default 5432).

## Environment

`.env.example` lists every knob:

| Variable | Controls | Default |
|---|---|---|
| `DATABASE_URL` / `TEST_DATABASE_URL` | Postgres connections | — |
| `PORT` | HTTP listen port | 3000 |
| `RESERVATION_DEFAULT_TTL_SECONDS` | Reservation TTL default | 900 |
| `SWEEP_INTERVAL_SECONDS` | sweep cadence | 30 |
| `SWEEP_LEASE_MS` | sweep single-executor lease | 60000 |
| `LOG_LEVEL` | pino level | info |
| `LOG_DIR` / `LOG_RETENTION_DAYS` | rotating log files | logs / 14 |
| `THROTTLE_GLOBAL_PER_MIN` | global rate limit | 300 |
| `THROTTLE_SUBMIT_PER_MIN` | submit/confirm/cancel buckets | 30 |
| `THROTTLE_CAPACITY_VIEW_PER_MIN` | capacity view bucket | 120 |
| `POSTGRES_PORT` / `TEST_DB_NAME` | compose-only: postgres host port / test database name | 5432 / capacity_test |

## CI (GitHub Actions)

1. lint (ESLint incl. boundaries) → 2. typecheck (`tsc --noEmit`) → 3. unit → 4. integration + e2e against a `postgres:17` service container, with the **≥90% coverage gate** → 5. Docker image build as a smoke check. Commitlint guards the history.

## Editor and IDE

- **`.editorconfig`**: tabs, width 4, LF, final newline.
- **`.vscode/settings.json`**: ESLint fix-on-save (ESLint is the formatter — no default formatter enabled), tab size 4.
- **`.vscode/extensions.json`** recommendations: ESLint, Prisma, Vitest.
- Shared so every contributor and agent gets identical behavior.

## Scripts (the single entry points)

`dev`, `build`, `start`, `lint`, `typecheck`, `test`, `test:unit`, `test:int`, `test:e2e`, `migrate` (deploy), `seed`, `reconcile` (the observability CLI).
