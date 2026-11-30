# Plan 003 — Shared library & ops endpoints

> **Executor rules:** git belongs to the project owner only — never add, stage, or commit. Touch only the files listed here; other agents and the owner may be working in parallel. Run all verification commands before reporting done.

**Goal:** `src/lib/` complete (prisma, logger, i18n, envelope, guards) plus the ops endpoints — `/healthz`, `/readyz`, `/metrics` — with throttling configured.

**Scope:** library modules only; no feature module (catalog/capacity/contracts/requests arrive in plans 004+). One seam is pinned below: the auth guard's customer lookup.

**Dependencies/decisions:** plans 001 + 002. Read first: [modules](../docs/design/modules.md) (folder structure, lib-never-imports-app), [api](../docs/design/api.md) (envelope, codes, logging), [ADR 0015](../docs/decisions/0015-api-contract-conventions.md), [ADR 0016](../docs/decisions/0016-observability-contract.md), [observability](../docs/design/observability.md) (log line schema, toolbox).

**Files (create only these):**
- `src/lib/prisma/` — `prisma.module.ts`, `prisma.service.ts` (extends PrismaClient; connects on init; shutdown hook)
- `src/lib/logger/` — pino with rotating files (daily, `LOG_RETENTION_DAYS`), levels `http|info|warn|error|fatal`; request-scoped context via AsyncLocalStorage holding `requestId` (generated per request, `X-Request-Id` honored)
- `src/lib/i18n/` — `en.ts` + `fa.ts` catalogs (a message key for every error code in api.md), `message-resolver.ts` (`resolve(code, locale)`; locale from `Accept-Language`, fallback `en`)
- `src/lib/dto/` — `envelope.ts` (`Envelope<T> = { data: T | null; meta: Record<string, unknown>; ok: boolean; message?: string; error?: string }`), `error-codes.ts` (all codes from api.md), `serialize.ts` (the class-transformer wrapper: `plainToInstance(Dto, input, { excludeExtraneousValues: true })` — the one place the whitelist option lives, [ADR 0021](../docs/decisions/0021-response-dtos-serialization-boundary.md)), base DTO classes
- `src/lib/http/` — `envelope.interceptor.ts` (wraps every controller return into `{ data, meta: {}, ok: true }`), `all-exceptions.filter.ts` (maps typed errors to the envelope with i18n `message` and the status-code map from api.md), `request-log.middleware.ts` (the `http`-level request line: method, path, status, duration, customerId, requestId — keys/payloads never logged), `http.module.ts` (global interceptor + filter + middleware)
- `src/lib/guards/` — `auth.guard.ts` (Bearer token → SHA-256 hex → resolves the customer via an injected `CUSTOMER_RESOLVER` token), `customer-resolver.ts` (the abstract `CUSTOMER_RESOLVER` interface — **the seam: lib must not import from app**; plan 004's contracts module provides the implementation), `current-customer.decorator.ts`
- `src/lib/utils/` — cursor encode/decode helpers (base64 of `createdAt,id` — used by plan 007)
- `src/app/ops/` — `ops.module.ts`, `controllers/health.controller.ts` (`/healthz` liveness; `/readyz` runs a `SELECT 1` via PrismaService), `controllers/metrics.controller.ts` (prom-client registry at `/metrics`; counters/histograms registered: http requests by route template/status, transition counters, guard-rejection counters by code, sweep gauges — domain code increments them from plans 005/006), throttler module (global 300/min; named buckets `submit` 30/min, `capacityView` 120/min — plan 007 applies the named buckets). Feature-module layout per [ADR 0020](../docs/decisions/0020-file-and-folder-naming-conventions.md); `lib/` modules stay flat — they are single-purpose.
- `src/app/app.module.ts` — **modify, do not rewrite** (plan 001 created it): wire PrismaModule, the global HttpModule (interceptor + filter + request-log middleware), the throttler, and the ops module.
- `src/lib/**/**.spec.ts` — unit tests: envelope mapping (success, domain error, validation error), message-resolver en/fa fallback, guard with a mocked resolver, cursor round-trip, serialize helper (unexposed fields dropped, bigint → number, Date → RFC 3339)

**Steps (phased):**

- **Phase 1 — prisma + logger + i18n:** files above; unit tests for the resolver and logger line shape (spy on the destination).
- **Phase 2 — envelope + filter + request logging:** global interceptor/filter; the status-code map from api.md (`400/401/404/409/429/5xx` shapes); unit tests for each mapped error class.
- **Phase 3 — guards + ops endpoints:** AuthGuard with the `CUSTOMER_RESOLVER` seam; health/metrics/throttling wired in `app.module.ts`; boot and curl the three ops endpoints.

**Acceptance criteria:**
1. `pnpm test:unit` green (new lib suites).
2. `pnpm dev` boots; `curl /healthz` → 200 envelope; `/readyz` → 200 against the compose postgres; `/metrics` exposes Prometheus text with the registered counters.
3. A request without a Bearer token logs exactly one `http` line containing requestId; no token value appears in `logs/app-*.jsonl`.
4. `pnpm lint` green — including boundaries (no lib→app import; the resolver seam is the only allowed abstraction).

**Verification:** run the acceptance items in order; include the `/readyz` envelope and a sample log line in the completion report.
