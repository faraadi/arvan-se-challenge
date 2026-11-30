# Concurrency Control

How many concurrent copies of the same transitions stay correct. Data access is ORM-only: the mechanisms are increment-then-verify and status-preconditioned updates ([ADR 0014](../decisions/0014-orm-only-increment-then-verify.md), superseding the raw-SQL mechanism of [ADR 0013](../decisions/0013-concurrency-protocol.md) — lock order, isolation, and retries stand). The strategy is first-come-first-served ([ADR 0012](../decisions/0012-first-come-first-served-allocation.md)); the algorithms are in [allocation algorithm](allocation-algorithm.md).

## The three serialization points

| Point | Mechanism | Protects |
|---|---|---|
| Request row | status-preconditioned updateMany — count 1 wins the transition | lifecycle: one transition out of Reserved, at most once (invariant 8) |
| Contract row | the usage increment takes the row lock first; gates 3–5 verified by read-back | the contract: ceiling, `maxPerCustomer`, allowlist (invariant 4) |
| Capacity row | the increment runs against the capacity CHECK — exhaustion surfaces as the constraint violation, caught outside the failed transaction ([ADR 0014](../decisions/0014-orm-only-increment-then-verify.md)) | availability: no over-allocation (invariant 1) |

A fourth arbitration point is structural: the unique (customer, Idempotency Key) index (invariant 10).

## One global lock order

**Request row → contract row → capacity rows**, with capacity rows always taken in canonical (resource, region) order. The order is cycle-free by rank: no transaction waits for an earlier-rank row while holding a later-rank one — nobody holds a capacity row while waiting for the contract row, and nobody holds the contract row while waiting for the Request row. It applies to every shape: submit (no Request row yet, so it starts at the contract row), Confirm, Cancel, the sweep, and the lazy expiry on read — **including counter shifts**: transitions touch the contract row before capacity rows, never the reverse.

## Isolation

READ COMMITTED — the PostgreSQL default. Correctness comes from row locks taken by the increments and status-preconditioned updates, not snapshots ([ADR 0013](../decisions/0013-concurrency-protocol.md), unchanged). Every increment and every status-preconditioned update re-evaluates against the latest committed row version, and the in-transaction read-back always sees our own uncommitted state — a check can never pass against a stale value.

## Contract checks under the contract-row lock

The usage increment serializes every concurrent submit for the same (customer, product) before any gate evaluates. `maxPerCustomer` is a COUNT of Active Requests under that lock — backed by the (customer, product, status) index; no maintained Active-Request counter exists, so there is nothing extra to drift or reconcile. The ceiling is deliberately not a CHECK constraint — grandfathering ([ADR 0006](../decisions/0006-quota-contract-semantics.md)) legitimately allows usage above a lowered ceiling; the read-back verification enforces it at submit.

## Deadlocks

Prevention is the lock order. The backstop: PostgreSQL detects any residual cycle (`40P01`, `deadlock_timeout` default) and kills one victim; the application retries the whole transaction in-request — up to 3 attempts with jittered backoff, also covering serialization failures (`40001`) and connection loss ([ADR 0013](../decisions/0013-concurrency-protocol.md), unchanged). Every retry is deterministic: the increment-then-verify either still passes or the outcome is already decided.

## The expiry sweep under multiple instances

1. **worker_lock lease:** CAS on `lockedUntil` — one instance sweeps at a time; the others skip the cycle. A dead instance's lease expires and the next cycle takes over ([ADR 0014](../decisions/0014-orm-only-increment-then-verify.md)). No process-local flags (AGENTS.md §7.5).
2. **Claims:** one Request per short transaction; the status precondition makes duplicates no-ops.
3. **Correctness without the lease:** even if two sweeps overlapped, each Expire is a no-op for the loser (invariant 12). The lease is ownership, not correctness.

## Idempotency arbitration

Two concurrent submits with the same (customer, key): both run the gates, both reach the insert; the unique index admits one. The loser's transaction rolls back — its increments vanish, no Request exists — then it reads the winner and compares the payload hash: equal → replay the original; different → conflict. A crash mid-submit is simpler: the transaction never existed, and the customer's retry with the same key creates the Request.

## Race matrix

| Race | Outcome |
|---|---|
| Two submits, last available unit | one increment commits; the loser's increment hits the capacity CHECK → transaction aborts, caught outside → `INSUFFICIENT_CAPACITY`, rejection in a fresh transaction ([ADR 0012](../decisions/0012-first-come-first-served-allocation.md)) |
| Two submits against the same ceiling | serialize on the contract row; the second's read-back rejects if it no longer fits |
| Same key, same payload, concurrently | unique index arbitrates; the loser replays the original Request |
| Same key, different payload | the loser reports a conflict |
| Confirm vs sweep at the Expiry deadline | both take the Request row via the status precondition; exactly one wins, the other no-ops — the customer gets a deterministic reply |
| Submit vs sweep on shared resources | rank order (contract before capacity) — no cycle |
| Two sweep instances | lease: one runs, one skips; overlaps would still be no-ops |

## Test obligations (topic 15)

- Last-unit race: N concurrent submits, one unit available → exactly one Reserved.
- Quota-ceiling race: N submits against the last headroom → the sum never exceeds the ceiling.
- Overlapping bundles: products sharing resources, concurrent submits → no deadlock under the canonical order, no partial reservations.
- Confirm vs sweep at the deadline → exactly one transition, counters shift once.
- Repeated Confirm / Cancel / sweep on the same Request → exactly one effect (invariants 8 and 12).
- Reconciliation after the churn: counters equal the sums over Request facts (invariant 13).
