# Plan 006 — Expiry worker & recovery

> **Executor rules:** git belongs to the project owner only — never add, stage, or commit. Touch only the files listed here; other agents and the owner may be working in parallel. Run all verification commands before reporting done.

**Goal:** the background expiration worker — single-executor via the `workerLock` lease, one request per short transaction — plus the recovery tests.

**Scope:** `src/app/expiry-worker/` and its integration tests. Reuses `requests.expireOne` from plan 005 — do not reimplement the transition.

**Dependencies/decisions:** plan 005. Read first: [allocation algorithm](../docs/design/allocation-algorithm.md) (the sweep section), [concurrency](../docs/design/concurrency.md) (multi-instance rules), [lifecycle](../docs/domain/lifecycle.md) (expiration after downtime), [ADR 0014](../docs/decisions/0014-orm-only-increment-then-verify.md) (the lease design), AGENTS.md §7.5 (no process-local flags).

**Files (create only these):**
- `src/app/expiry-worker/` — `expiry-worker.module.ts` + `providers/expiry-worker.service.ts` (layout per [ADR 0020](../docs/decisions/0020-file-and-folder-naming-conventions.md)): `@nestjs/schedule` interval from `SWEEP_INTERVAL_SECONDS`; each cycle: (1) **lease** — `updateMany({ where: { name: 'sweep', lockedUntil: { lte: now } }, data: { lockedUntil: now + SWEEP_LEASE_MS } })`; count 0 → skip the cycle (another instance holds it); (2) **claim loop** — repeat: `findFirst({ where: { status: 'RESERVED', expiry: { lte: now } } })`, run `requests.expireOne(id)` in its own short transaction, until no candidate; (3) increment the sweep metrics from plan 003 (cycles run / skipped, expired transitions). No `SKIP LOCKED`, no advisory locks — the lease is the single-executor gate. Pin `SWEEP_LEASE_MS` above the worst-case cycle time (default 60s vs the 30s interval): a cycle that outlives its lease lets another instance start mid-run — safe (guarded no-ops), it only wastes work.
- `test/integration/worker.spec.ts` — against `TEST_DATABASE_URL`; **no sleeps** (insert pre-expired rows).

**Steps (phased):**

- **Phase 1 — worker:** the service per the pinned design; unit test with a mocked requests service (lease acquired → loop called; lease held → skipped).
- **Phase 2 — integration tests:**
  - backlog drain: insert ~50 pre-expired Reserved requests; one sweep cycle → all `EXPIRED` with correct events; capacity/quota counters fully returned; `pnpm reconcile` zero drift.
  - redundant safety: run two cycles back-to-back and concurrently over the same backlog → exactly one Expired transition per request, counters shift once (invariant 8/12).
  - lease arbitration: hold the lease row manually → the worker skips and logs; release → the next cycle takes over (simulates a dead instance — the lease simply expires).
  - the deadline race: a Reserved request pre-expired, then `confirm()` called concurrently with `expireOne` → exactly one transition wins; the confirm either succeeds or gets `TERMINAL_STATE_CONFLICT` — never a double effect.

**Acceptance criteria:**
1. `pnpm test:int` green including the new worker suite; run twice for determinism.
2. `pnpm reconcile` zero drift after the backlog + race tests.
3. `pnpm dev` logs one sweep cycle per interval (with the compose DB); lease metrics visible on `/metrics`.
4. `pnpm lint` + `pnpm typecheck` green.

**Verification:** run the acceptance items; include the backlog-drain event count and the metrics sample in the completion report.
