# 0013 — Concurrency protocol: serialization points, lock order, READ COMMITTED

**Status:** Accepted (project owner, 2026-11-30) — mechanism superseded by [ADR 0014](0014-orm-only-increment-then-verify.md) (ORM-only data access, increment-then-verify); the lock order, READ COMMITTED isolation, and retry policy below stand unchanged.

**Context:** Many instances may run the same transitions at once: submits racing for the last capacity unit, per-customer contract races, overlapping product bundles, sweeps racing customer Confirms. AGENTS.md §7.3 requires explicit transaction boundaries, lock acquisition order, deadlock behavior, and duplicate handling. One decision was deliberately deferred from the [product & contract model](../domain/product-and-contract-model.md): the backing mechanism for `maxPerCustomer`.

**Decision:**

- **Three serialization points, one global lock order:** the Request row (the status guard) → the Quota row (`FOR UPDATE`) → capacity rows, always taken in canonical (resource, region) order via guarded statements. No transaction waits for an earlier-rank row while holding a later-rank one, so the order is cycle-free across all transition shapes.
- **Checks are the writes.** Capacity reservation is the guarded `UPDATE … WHERE reserved + allocated + q ≤ total`; there is no application-level read-check-write. The Quota row lock serializes contract checks (invariant 4). `maxPerCustomer` is a COUNT of Active Requests under that lock — no maintained count counter.
- **Isolation level is READ COMMITTED** (the PostgreSQL default). No SERIALIZABLE. Correctness comes from row locks and guarded statements, not snapshots; each guarded UPDATE re-evaluates against the latest committed row version.
- **The contract ceiling is not a database CHECK constraint** — grandfathering (ADR 0006) legitimately allows usage above a lowered ceiling; the ceiling is enforced only by the guarded submit check. Capacity counters do carry CHECK constraints: non-negative, and `reserved + allocated ≤ total`.
- **Transient failures are retried in-request:** up to 3 attempts with jittered backoff on deadlock victim (`40P01`), serialization failure (`40001`), and connection loss. Guards make every attempt a deterministic outcome.
- **The expiry sweep runs on at most one instance at a time:** each run tries a PostgreSQL session-level advisory lock; the loser skips the cycle. The lock auto-releases if the sweeping instance dies, so another instance takes the next cycle. Claims use `SELECT … FOR UPDATE SKIP LOCKED`; any duplicate remains a guarded no-op (invariant 12). No process-local flags (AGENTS.md §7.5).
- **Idempotency arbitration:** unique `(customer, Idempotency Key)` plus payload hash. The unique-violation loser compares hashes and either replays the original Request or reports a conflict (invariant 10).

**Alternatives:** SERIALIZABLE with optimistic-concurrency retries (rejected: retry storms, and nothing the guards don't already guarantee). A maintained Active-Request counter (rejected: extra state to keep correct and reconcile; per-customer counts are small and indexed). A dedicated coordination table for the sweep (rejected: advisory locks provide it with no schema).

**Consequences:** Deadlocks are prevented by ordering and survive only as rare backstop events absorbed by bounded retry. All multi-instance behavior is explainable from the database alone. The concurrency test obligations are listed in [concurrency design](../design/concurrency.md). Guarded statements run as parameterized raw SQL (AGENTS.md §9); the ORM is used for everything else.
