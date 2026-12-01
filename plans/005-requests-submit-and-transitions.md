# Plan 005 — Requests: submit, transitions, events

> **Executor rules:** git belongs to the project owner only — never add, stage, or commit. Touch only the files listed here; other agents and the owner may be working in parallel. Run all verification commands before reporting done.

**Goal:** the request aggregate — submit with the six gates, Confirm/Cancel/expireOne, the event log — plus the full integration race suite against real PostgreSQL.

**Scope:** `src/app/requests/` and integration tests. The sweep worker itself is plan 006; here we only build `expireOne` (the transition) and its lazy-expiry use on read.

**Dependencies/decisions:** plan 004 (capacity/contracts interfaces, by name). Read first: [allocation algorithm](../docs/design/allocation-algorithm.md) (the submit steps — follow them in order), [lifecycle](../docs/domain/lifecycle.md), [invariants](../docs/domain/invariants.md), [concurrency](../docs/design/concurrency.md) (race matrix), [ADR 0009](../docs/decisions/0009-persisted-rejection-outcomes.md), [ADR 0012](../docs/decisions/0012-first-come-first-served-allocation.md), [ADR 0019](../docs/decisions/0019-idempotency-keys-retained-indefinitely.md), [testing strategy](../docs/testing/strategy.md) (no-sleep discipline).

**Files (create only these):**
- `src/app/requests/` — `requests.module.ts`, `providers/requests.service.ts`, `providers/requests.repository.ts`, `types/` (`SubmitResult`, the bundle-expansion item shape) — layout per [ADR 0020](../docs/decisions/0020-file-and-folder-naming-conventions.md). Pinned interface:
  - `submit(customerId, { productSku, regionCode, quantity, reservationTtlSeconds? })` → `{ request }` — one transaction, steps **in order**: (1) idempotency lookup by `(customerId, idempotencyKey)` — found: compare payload hash, equal → return the original with current status, different → `IDEMPOTENCY_CONFLICT`; (2) gates 1–2 via catalog + `capacity.poolsExist` (reject reasons: `PRODUCT_INACTIVE`, `NOT_OFFERED_IN_REGION`, `CAPACITY_POOL_MISSING`, `QUANTITY_NOT_MULTIPLE`, `EXCEEDS_MAX_PER_REQUEST`); (3) `contracts.reserveContract(tx, …)` (gate 3 + 5); (4) gate 4: `tx.request.count({ customerId, productId, status: { in: [RESERVED, CONFIRMED] } })` vs `maxPerCustomer` → `ACTIVE_REQUEST_CAP_REACHED`; (5) `capacity.reserveBundle(tx, expansion)` (gate 6) — expansion = quantity × per-unit from the **live bundle, snapshotted now**; (6) insert the Request (`RESERVED`, `expiry = now + ttl`, ttl = `min(requested, default)`, requested only shortens) + `requestResources` snapshot + event `reserved`. Any gate failure → the rejection transaction — **always a fresh one**: a failed submit transaction has already aborted (constraint errors end a transaction), so the rejection insert never shares it: insert `REJECTED` with the reason code + event `rejected`; **key consumed either way**. **Capacity exhaustion arrives as the capacity CHECK violation** (a Prisma constraint-failure error whose underlying Postgres code is `23514` on the `capacity` table) — catch it **outside** the failed transaction, map it to `INSUFFICIENT_CAPACITY`, and never retry it: a deterministic outcome, not a transient failure. Wrap the whole call in a 3-attempt jittered retry on `40P01`/`40001`/connection loss only.
  - `confirm(customerId, id)` / `cancel(customerId, id)` — guarded `updateMany({ where: { id, status: 'RESERVED' } })`; count 1 → shifts **in the global lock order — `contracts.commitContractUsage`/`releaseContractUsage` first, then `capacity.commitReservation`/`releaseReservation`** (the same order applies to `expireOne`) + event; count 0 → read current status → `TERMINAL_STATE_CONFLICT`. Ownership: foreign id → `NOT_FOUND`.
  - `expireOne(id)` — guarded updateMany with `status: 'RESERVED'` and `expiry <= now`.
  - `get(customerId, id)` — lazy expiry first (best-effort `expireOne` when stale), then read; `list(customerId, filters, pagination)`; `events(customerId, id)`.
- `test/integration/` — `submit.spec.ts`, `transitions.spec.ts`, `races.spec.ts` — run against `TEST_DATABASE_URL`; a bootstrap helper runs `migrate deploy` + seed once (advisory-lock serialized across workers), and each suite creates isolated fixtures cleaned up in FK-safe order instead of truncating shared seed rows. **No sleeps:** expiry tests insert pre-expired rows.

**Steps (phased — one sub-agent per phase, each phase ends green):**

- **Phase 1 — module + repo + submit happy path:** the transaction wiring exactly per allocation-algorithm.md; integration test: submit → Reserved, snapshot rows written, counters shifted.
- **Phase 2 — gates and rejections:** every reason code has a test; replay (200 semantics at service level) and `IDEMPOTENCY_CONFLICT`; **concurrent same-key races: catch the unique violation (`P2002` on `(customerId, idempotencyKey)`) outside the failed transaction — after rollback, re-read the winner and compare payload hashes → replay or conflict; check the constraint target, never blanket-map an unrelated `P2002` to replay;** rollback test — force `INSUFFICIENT_CAPACITY` on the second bundle resource → assert **nothing** held (counters, snapshot, request all absent for that key).
- **Phase 3 — transitions:** confirm/cancel happy, terminal conflicts, repeated actions, expireOne on pre-expired rows, lazy expiry on read.
- **Phase 4 — the race suite (the crown jewel):** last-unit race (50 concurrent submits, 1 unit → exactly 1 Reserved, 49 Rejected `INSUFFICIENT_CAPACITY`); quota-ceiling race; `maxPerCustomer` race; overlapping bundles (no deadlock, no partial); same-key concurrent (one Request, loser replays); confirm-vs-expireOne at the deadline (exactly one transition, counters shift once). Use `Promise.allSettled` with a barrier; assert on outcomes, never on interleaving.
- **Phase 5 — reconciliation:** after all races, run `DATABASE_URL=$TEST_DATABASE_URL pnpm reconcile` — drift must be zero. The churn-sanity test also reconciles capacity/quota counters against the Request facts in-suite, so the check is meaningful even before cleanup.

**Acceptance criteria:**
1. `pnpm test:int` green — every test above passing deterministically (run twice to prove no flakiness).
2. `DATABASE_URL=$TEST_DATABASE_URL pnpm reconcile` exits 0 after the race suite (the suite must not leave fixture residue).
3. `pnpm lint` + `pnpm typecheck` green.
4. Coverage thresholds still hold.
5. **Never weaken, skip, or delete a test to make it pass** — fix the code or report the failure honestly; the reviewer checks real command output, not prose summaries.

**Verification:** run the full `test:int` twice; run reconcile against the test database immediately after; include the last-unit race's final counter state and the reconcile output in the completion report.
