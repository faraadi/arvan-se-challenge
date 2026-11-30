# Plan 002 — Schema, migrations, seed, reconcile

> **Executor rules:** git belongs to the project owner only — never add, stage, or commit. Touch only the files listed here; other agents and the owner may be working in parallel. Run all verification commands before reporting done.

**Goal:** the full database schema deployed via `prisma migrate deploy`, seeded idempotently, with the reconciliation CLI green.

**Scope:** Prisma schema, the initial migration (with manual SQL for CHECKs, the partial index), the seed script, the reconcile script. No application modules (they arrive in plans 003–005).

**Dependencies/decisions:** plan 001 (package + compose). Read first: [database schema](../docs/design/database-schema.md), [ADR 0018](../docs/decisions/0018-schema-conventions.md) (naming, UUID v7, hashed keys, merged quotas), [resource model](../docs/domain/resource-model.md) (base units), [ADR 0009](../docs/decisions/0009-persisted-rejection-outcomes.md) (rejected → no snapshot rows).

**Files (create only these):**
- `prisma/schema.prisma` — every model from database-schema.md: `regions`, `resources`, `products`, `productResources`, `productOfferings`, `capacity`, `customers`, `quotas`, `requests`, `requestResources`, `requestEvents`, `workerLock`. camelCase fields with `@map` snake_case columns, `@@map` table names, `@default(uuid(7))` ids, `BigInt` quantities, enums `requestStatus` (RESERVED/CONFIRMED/CANCELLED/EXPIRED/REJECTED) and `requestActor` (CUSTOMER/SYSTEM), `apiKeyHash` unique on customers, `quotas` merged (ceiling, maxPerCustomer nullable, reserved, allocated), indexes: `(customerId, productId, status)` on requests, partial `(status, expiry) WHERE status='RESERVED'` **via migration SQL**, `(customerId, createdAt)` on requests, `(requestId, occurredAt)` on requestEvents.
- `prisma/migrations/<timestamp>_init/migration.sql` — generated with `pnpm prisma migrate dev --create-only --name init`, then edited to add: CHECK (`reserved >= 0 AND allocated >= 0 AND reserved + allocated <= total`) on capacity; CHECK non-negative on quota counters and `quantity >= 1` on requests; the partial index; keep the enum DDL Prisma generates.
- `prisma/seed.ts` — idempotent (upserts), runs via `pnpm seed`.
- `scripts/reconcile.ts` — the two drift queries from database-schema.md, run via `pnpm reconcile`; exit 1 if any drift ≠ 0.

**Steps (phased):**

- **Phase 1 — Schema:** write `schema.prisma` exactly per the docs; `pnpm prisma validate`.
- **Phase 2 — Migration:** start the compose postgres (`docker compose up -d postgres`); `pnpm prisma migrate dev --create-only --name init`; edit the generated SQL to add the CHECKs and the partial index; apply with `pnpm prisma migrate deploy`; re-run `migrate deploy` to prove idempotence.
- **Phase 3 — Seed:** upsert — regions `tehran`, `shiraz`; resources `cpu` (millicore), `ram` (MiB), `storage` (GiB), `gpu`, `ip`, `managed`; products: `vm-s` and `vm-m` (discrete, increment 1; bundles: vm-s = 2000 cpu + 4096 ram + 50 storage + 1 ip; vm-m = 4000 + 8192 + 100 + 1), `block-storage` (divisible, increment 1, bundle = 1 storage), `public-ip` (discrete, bundle = 1 ip), `managed-k8s` (discrete, bundle = 1 managed + 2000 cpu + 4096 ram); `maxPerRequest` examples per product; offerings for both regions; capacity pools for every (resource, region) — abundant for most, **one deliberately scarce pool** (e.g. `ip` in `tehran`, total 5) plus a small gpu pool; customers `alice`, `bob`, `carol` with API keys `dev-token-alice`, `dev-token-bob`, `dev-token-carol` stored as SHA-256 hex (hash computed at seed time); quotas: alice → vm-s (ceiling 10, maxPerCustomer 3), vm-m, block-storage, public-ip; bob → subset; **carol → no quota row for vm-m** (allowlist testing); one product with no quota row for anyone (e.g. `managed-k8s`) to prove `NO_QUOTA_ROW`; and the **`workerLock` row** — `name: 'sweep'`, `lockedUntil` in the past (upsert — plan 006's lease CAS requires this row to exist; without it the worker silently never runs).
- **Phase 4 — Reconcile:** implement `scripts/reconcile.ts` with both queries (snake_case physical names, exactly as in database-schema.md).

**Acceptance criteria:**
1. `pnpm prisma migrate deploy` twice — second run is a no-op.
2. `pnpm seed` twice — second run changes nothing (upserts).
3. `pnpm reconcile` exits 0 with zero drift on all rows.
4. A direct `UPDATE capacity SET reserved = reserved + 999999999 ...` fails on the CHECK constraint (run via psql, expect failure — proves invariant 1's backstop).
5. `pnpm lint` and `pnpm typecheck` still pass.

**Verification:** run each acceptance item; include the psql CHECK-failure output in the completion report.
