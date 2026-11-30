# Plan 004 — Catalog, capacity, contracts

> **Executor rules:** git belongs to the project owner only — never add, stage, or commit. Touch only the files listed here; other agents and the owner may be working in parallel. Run all verification commands before reporting done.

**Goal:** the three data modules — `catalog` (with child modules), `capacity`, `contracts` — services and repositories only (controllers arrive in plan 007), with the increment-then-verify reservation primitives and unit tests.

**Scope:** no HTTP, no requests aggregate (plan 005 orchestrates using these services).

**Dependencies/decisions:** plans 002 + 003. Read first: [modules](../docs/design/modules.md) (hierarchy, ownership, transaction wiring), [allocation algorithm](../docs/design/allocation-algorithm.md) (submit steps 3–4), [concurrency](../docs/design/concurrency.md), [ADR 0014](../docs/decisions/0014-orm-only-increment-then-verify.md) (ORM-only primitive), [ADR 0006](../docs/decisions/0006-quota-contract-semantics.md), [entities](../docs/domain/entities.md).

**Files (create only these):**
- `src/app/catalog/` — `catalog.module.ts` (parent) + children `regions/`, `resources/`, `products/`, `offerings/`, each per [ADR 0020](../docs/decisions/0020-file-and-folder-naming-conventions.md): `<name>.module.ts`, `providers/<name>.service.ts`, `providers/<name>.repository.ts`, `types/`. Public interface: `listRegions()`, `listProducts(regionCode)` (with `productResources` preloaded), `getProductWithBundle(sku)` (throws `UNKNOWN_PRODUCT`), `offeringExists(productId, regionId)`.
- `src/app/capacity/` — `capacity.module.ts`, `providers/capacity.service.ts`, `providers/capacity.repository.ts`, `types/` (the `ReservationItem` shape). Pinned interface:
  - `reserveBundle(tx, items: { resourceId, regionId, qty }[])` — for each item **in canonical (resourceId, regionId) order**: `updateMany` increment `reserved += qty` (count 0 → `CAPACITY_POOL_MISSING`), then read the row back as a defensive assertion. **Exhaustion surfaces from the capacity CHECK itself:** an increment that would exceed `total` raises the constraint violation (a Prisma constraint-failure error whose underlying Postgres code is `23514` on the `capacity` table) — **let it propagate unchanged**; the orchestrator (plan 005) catches it outside the failed transaction.
  - `commitReservation(tx, items)` — `reserved −= qty`, `allocated += qty` per item.
  - `releaseReservation(tx, items)` — `reserved −= qty` per item.
  - `poolsExist(items)` → boolean (gate 1).
  - `availability(regionCode)` — plain reads; returns resource rows plus per-product `maxOrderableUnits` (floor of min over bundle resources; calls catalog's `listProducts` — service→service is allowed).
- `src/app/contracts/` — `contracts.module.ts`, `providers/contracts.service.ts`, `providers/contracts.repository.ts` (+ the `CUSTOMER_RESOLVER` implementation provider), `types/`. Pinned interface:
  - `authenticate(rawKey)` → customer or `null` (SHA-256 hex lookup; also provides the `CUSTOMER_RESOLVER` implementation for the lib guard).
  - `reserveContract(tx, { customerId, productId, qty })` — `updateMany` increment `quotas.reserved += qty` (count 0 → `NO_QUOTA_ROW`), read back, throw `QUOTA_CEILING_EXCEEDED` if `reserved + allocated > ceiling` (grandfathering: only new submissions are checked).
  - `commitContractUsage(tx, …)` / `releaseContractUsage(tx, …)` — counter shifts.
- Unit tests per service with a mocked transaction client: assert the increment-then-verify call sequence, the exact error codes thrown, and the `maxOrderableUnits` math (including the zero-exhaustion and floor cases).

**Steps (phased):**

- **Phase 1 — catalog:** parent + four children; services/repositories; unit tests for bundle preloading and `UNKNOWN_PRODUCT`.
- **Phase 2 — capacity:** repository with the increment-then-verify pattern (no raw SQL — ORM only, ADR 0014); service incl. `availability` math; unit tests with the mocked tx client.
- **Phase 3 — contracts:** repository + service; `authenticate` + the `CUSTOMER_RESOLVER` provider registered against the lib guard's token; unit tests (allowlist, ceiling, grandfathering case: lowered ceiling does not throw for existing usage).

**Acceptance criteria:**
1. `pnpm test:unit` green — every new service suite.
2. `pnpm lint` green — boundaries plugin passes (catalog/capacity/contracts do not import each other's internals; capacity→catalog goes through the public service only).
3. `pnpm typecheck` green.
4. A wiring smoke: `pnpm dev` boots with all three modules registered (no endpoint expected yet).

**Verification:** run each acceptance item; list the public interfaces you exported in the completion report (plan 005 consumes them by name).
