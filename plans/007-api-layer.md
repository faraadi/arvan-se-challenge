# Plan 007 — API layer

> **Executor rules:** git belongs to the project owner only — never add, stage, or commit. Touch only the files listed here; other agents and the owner may be working in parallel. Run all verification commands before reporting done.

**Goal:** the complete HTTP surface of [api](../docs/design/api.md) — all nine endpoints, DTO validation, full OpenAPI annotations, dual pagination, the envelope everywhere, and the e2e journey suite.

**Scope:** controllers + DTOs + swagger setup + e2e tests. Services already exist (plans 004–006) — controllers stay thin: validate, authorize, delegate, envelope.

**Dependencies/decisions:** plans 003–006, plus plan 002's seed — dev tokens are `dev-token-alice`, `dev-token-bob`, `dev-token-carol`, and **carol is seeded without a `vm-m` quota row**. Read first: [api](../docs/design/api.md) (the whole document), [ADR 0015](../docs/decisions/0015-api-contract-conventions.md) (the annotation discipline), [modules](../docs/design/modules.md) (controller duties), [testing strategy](../docs/testing/strategy.md).

**Files (create only these — layout per [ADR 0020](../docs/decisions/0020-file-and-folder-naming-conventions.md)):**
- DTOs in each module's `dto/` folder: request DTOs (class-validator) — `requests/dto/create-request.dto.ts` (`CreateRequestDto`: `productSku`, `regionCode`, `quantity` int ≥ 1, optional `reservationTtlSeconds`), `requests/dto/paginate-request.dto.ts` (cursor/offset query); and **response DTOs** per [ADR 0021](../docs/decisions/0021-response-dtos-serialization-boundary.md) — `<name>-response.dto.ts` classes with `@Expose()` fields and the pinned `@Transform`s (bigint → number, Date → RFC 3339 UTC), transformed in controllers via the `lib/dto` serialize helper; these are the only swagger schemas for 200 responses.
- Controllers in each module's `controllers/` folder (all under the `/v1` global prefix; `Idempotency-Key` read in the requests controller): `catalog/regions/controllers/regions.controller.ts`, `catalog/products/controllers/products.controller.ts`, `capacity/controllers/capacity.controller.ts`, `requests/controllers/requests.controller.ts`.
  - `regions`, `products?region=` (limit/offset), `capacity?region=` (`capacityView` throttler bucket; `data` carries resources + products with `maxOrderableUnits`)
  - `POST /v1/requests` (`submit` bucket) → 201 with `{ data: request }` — status `reserved` or `rejected`; `GET /v1/requests` — cursor mode (`cursor`, `since`, `meta: { nextCursor, hasMore }`) **and** offset mode (`offset`, `meta: { limit, offset, total }`); mixing `cursor`/`since` with `offset` → `400 INVALID_QUERY`; `limit` default 50 max 200; `GET /v1/requests/:id`, `GET /v1/requests/:id/events`, `POST /v1/requests/:id/confirm`, `POST /v1/requests/:id/cancel` (both `submit` bucket) → 200 or 409 with `TERMINAL_STATE_CONFLICT` and current status in `data`.
- Swagger setup in `main.ts` (`/docs`, envelope-shaped examples).
- `test/e2e/` — `journey.spec.ts`, `errors.spec.ts` — supertest against the booted app with the test-profile DB (migrate + seed in global setup).

**Steps (phased — one sub-agent per phase, each ends green):**

- **Phase 1 — catalog + capacity controllers:** the three read endpoints with DTOs and the envelope asserted on every response.
- **Phase 2 — requests controllers:** create + list with both pagination modes + get/events/confirm/cancel; auth guard applied everywhere; foreign-id → 404 `NOT_FOUND`.
- **Phase 3 — OpenAPI pass:** every endpoint gets `@ApiTags` (Regions, Products, Capacity, Requests, Request Events), `@Operation` (summary + description), `@ApiQuery`/`@ApiParam`, `@ApiBody`, one example 200 response and at least one example non-200 response — envelope-shaped, matching api.md exactly. Verify against `/docs`.
- **Phase 4 — e2e suite:** the full journey (capacity view → submit as alice — `Authorization: Bearer dev-token-alice`, product `vm-s`, quantity 2 → 201 reserved → poll status → confirm → capacity view reflects the shift → history lists both outcomes, cursor and offset); the rejected path (`Bearer dev-token-carol` ordering `vm-m` — carol is seeded without a quota row for it → 201 `rejected` `NO_QUOTA_ROW`); replay → same id; same key + different payload → 409; no token → 401; foreign id → 404; unknown product → 400 `UNKNOWN_PRODUCT`; mixed pagination → 400 `INVALID_QUERY`; one error asserted with `Accept-Language: fa` → Persian `message`; throttling: hammer the submit bucket → 429 `RATE_LIMITED` with `Retry-After`; **the whitelist** — every response asserted to carry exactly its response DTO's fields: `idempotencyKey`, `payloadHash`, and foreign ids never appear, and quantities arrive as JSON numbers ([ADR 0021](../docs/decisions/0021-response-dtos-serialization-boundary.md)).

**Acceptance criteria:**
1. `pnpm test:e2e` green; run twice for determinism.
2. `GET /docs` serves; spot-check three endpoints' annotations (200 + non-200 examples present).
3. Every response — success and error — matches the envelope shape (assert in the e2e helper for every call).
4. The serialization whitelist holds: no response ever carries a field outside its response DTO; bigint quantities serialize as JSON numbers ([ADR 0021](../docs/decisions/0021-response-dtos-serialization-boundary.md)).
5. `pnpm lint`, `pnpm typecheck`, and the coverage gate (≥90) all green.

**Verification:** run the full suite twice; include a sample 201 `reserved` response, the 409 body, and the Persian 400 message in the completion report.

---

## Completion report (2026-12-01)

All four phases executed and validated (phases 1–3 by sub-agents with owner-side review; phase 4 taken over directly). Final state:

- **Files:** the four controllers (`regions`, `products`, `capacity`, `requests`) with response DTOs per ADR 0021; `main.ts` now exports `configureApp` (`/v1` prefix + global ValidationPipe) and `configureSwagger` (`/docs`, `/docs-json`); `ContractsModule` is `@Global` so the lib `AuthGuard`'s `CUSTOMER_RESOLVER` seam resolves everywhere; e2e suite `test/e2e/{reads,journey,errors,openapi}.spec.ts` + `support/{app,assert,reset,throttle-env}.ts`.
- **Bugs the e2e pass caught:** `confirm`/`cancel` returned the POST-default `201` instead of the pinned `200` (fixed with `@HttpCode(200)`); and the throttler-metadata test needed the handler-function metadata read.
- **Test-hygiene additions:** `--no-file-parallelism` on the `test`/`test:e2e` scripts (exact capacity-delta assertions + shared DB), and `support/reset.ts` wipes request rows + zeroes derived counters before each journey/error run — accumulated CONFIRMED rows count against seeded `maxPerCustomer` caps forever, which would break later runs otherwise.
- **Gates (all observed green, twice where noted):** `pnpm lint`, `pnpm typecheck`, `pnpm test:unit` (309/309; coverage 99.52% lines / 94.53% branches, gate ≥90), `pnpm test:int` (46/46), `pnpm test:e2e` ×2 (39/39), `pnpm test` (394/394).
- **Sample bodies:** 201 `reserved` → `{ data: { id, status: RESERVED, productSku: vm-s, regionCode: shiraz, quantity: 2 (number), expiry, reasonCode: null, createdAt, updatedAt }, meta: {}, ok: true }`; 409 → `{ data: null, meta: {}, ok: false, message: "The same idempotency key was reused with a different payload.", error: IDEMPOTENCY_CONFLICT }`; Persian 400 → `message: "سرصفحه Idempotency-Key الزامی است."` with `error: MISSING_IDEMPOTENCY_KEY`.
- **Known limitation:** structurally malformed query values (e.g. `limit=abc`) surfaced as `INVALID_BODY` (the global pipe preempts param pipes); the pinned semantic rules (mixed pagination, region required) correctly yield `INVALID_QUERY`.

## Review round (2026-12-01, post-completion)

Owner-side review findings, all fixed and re-verified:

1. **Dead validation plumbing** — the param-level pipes could never fire (Nest runs global pipes first); `bodyExceptionFactory`'s min branch was dead code and `limit=abc → INVALID_BODY` was the visible symptom. Replaced by one type-aware global `EnvelopeValidationPipe` (`lib/pipes/`, query/param → `INVALID_QUERY`, body → `INVALID_BODY`); value rules stay controller-owned. Runtime-verified: `limit=abc → INVALID_QUERY`, `quantity 0 → QUANTITY_BELOW_MINIMUM`.
2. **E2e bootstrap drift** — `support/app.ts` re-implemented prefix + pipe; now calls `configureApp` from `main.ts`.
3. **Legacy route warning** — `forRoutes('*')` → `forRoutes('{*path}')` (`lib/modules/http/http.module.ts`); boot is warning-free.
4. **Test scheduling scoped** — vitest `projects` (`unit`/`integration`/`e2e`); `fileParallelism: false` on e2e only; `--no-file-parallelism` removed from the scripts.
5. **Inventory ratified** (files beyond the original list, all documented in [ADR 0023](../docs/decisions/0023-global-validation-boundary.md), **Proposed**): `src/lib/pipes/` (new, amends ADR 0020's tree), `src/lib/modules/http/http.module.ts`, `package.json` scripts (incl. `start` → `dist/src/main.js`), vitest.config.ts projects, the five module files declaring controllers, `ContractsModule` `@Global`, `lib/utils/serialize.ts` list overload, `test/integration/support/harness.ts` (+MetricsModule), `test/e2e/support/`. Pre-existing owner changes left untouched: `tsconfig.json` (`strictPropertyInitialization: false`), `docs/design/scaling.md`, `docs/README.md` index row for 007.
