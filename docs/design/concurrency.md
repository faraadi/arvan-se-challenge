# Concurrency Control

How many concurrent copies of the same transitions stay correct. The protocol is decided in [ADR 0013](../decisions/0013-concurrency-protocol.md); the strategy (first-come-first-served) in [ADR 0012](../decisions/0012-first-come-first-served-allocation.md). The algorithm each transition runs is in [allocation algorithm](allocation-algorithm.md).

## The three serialization points

| Point | Mechanism | Protects |
|---|---|---|
| Request row | the guarded status UPDATE | lifecycle: one transition out of Reserved, at most once (invariant 8) |
| Quota row | `SELECT … FOR UPDATE` on `(customer, product)` | the contract: ceiling, `maxPerCustomer`, allowlist (invariant 4) |
| Capacity row | the guarded `UPDATE … WHERE reserved + allocated + q ≤ total` | availability: no over-allocation, by construction (invariant 1) |

A fourth arbitration point is structural: the unique `(customer, Idempotency Key)` index (invariant 10).

## One global lock order

**Request row → Quota row → capacity rows**, with capacity rows always taken in canonical (resource, region) order. The order is cycle-free by rank: no transaction waits for an earlier-rank row while holding a later-rank one — nobody holds a capacity row while waiting for a Quota row, and nobody holds a Quota row while waiting for a Request row. It applies to every shape: submit (no Request row yet, so it starts at the Quota row), Confirm, Cancel, the sweep, and the lazy expiry on read.

## Isolation

READ COMMITTED — the PostgreSQL default. Correctness comes from row locks and guarded statements, not snapshots ([ADR 0013](../decisions/0013-concurrency-protocol.md)). A guarded UPDATE always re-evaluates its condition against the latest committed row version, so a check can never pass against a stale value.

## Contract checks under the Quota row lock

All gates 3–5 run while the Quota row is locked: every concurrent submit for the same `(customer, product)` serializes there. `maxPerCustomer` is a COUNT of Active Requests under that lock — backed by a `(customer, product, status)` index. No maintained Active-Request counter exists, so there is nothing extra to drift or reconcile.

## Deadlocks

Prevention is the lock order. The backstop: PostgreSQL detects any residual cycle (`40P01`, `deadlock_timeout` default) and kills one victim; the application retries the whole transaction in-request — up to 3 attempts with jittered backoff, also covering serialization failures (`40001`) and connection loss ([ADR 0013](../decisions/0013-concurrency-protocol.md)). Every retry is deterministic: the guard either still passes or the outcome is already decided.

## The expiry sweep under multiple instances

1. **Single-executor gate:** a session-level advisory lock on a fixed constant. One instance sweeps at a time; the others skip the cycle. If the sweeping instance dies, its session ends and the lock auto-releases — the next instance takes over on its next cycle. No process-local flags (AGENTS.md §7.5).
2. **Claims:** `FOR UPDATE SKIP LOCKED`, one Request per transaction ([allocation algorithm](allocation-algorithm.md)).
3. **Correctness without the gate:** even if two sweeps overlapped, each Expire is a guarded no-op for the loser (invariant 12). The gate is ownership, not correctness.

## Idempotency arbitration

Two concurrent submits with the same `(customer, key)`: both run the gates, both reach the insert; the unique index admits one. The loser's transaction rolls back — no counters, no Request — then it reads the winner and compares the payload hash: equal → replay the original; different → conflict. A crash mid-submit is simpler: the transaction never existed, and the customer's retry with the same key creates the Request.

## Race matrix

| Race | Outcome |
|---|---|
| Two submits, last available unit | one guarded UPDATE commits; the loser gets zero rows → `INSUFFICIENT_CAPACITY` (ADR 0012) |
| Two submits against the same ceiling | serialize on the Quota row; the second reads updated usage and is rejected if it no longer fits |
| Same key, same payload, concurrently | unique index arbitrates; the loser replays the original Request |
| Same key, different payload | the loser reports a conflict |
| Confirm vs sweep at the Expiry deadline | both take the Request row; exactly one transition wins, the other no-ops — the customer gets a deterministic reply |
| Submit vs sweep on shared resources | rank order (quota before capacity) — no cycle |
| Two sweep instances | advisory gate: one runs, one skips; duplicates would still be no-ops |

## Test obligations (topic 15)

- Last-unit race: N concurrent submits, one unit available → exactly one Reserved.
- Quota-ceiling race: N submits against the last headroom → the sum never exceeds the ceiling.
- Overlapping bundles: products sharing resources, concurrent submits → no deadlock under the canonical order, no partial reservations.
- Confirm vs sweep at the deadline → exactly one transition, counters shift once.
- Repeated Confirm / Cancel / sweep on the same Request → exactly one effect (invariants 8 and 12).
- Reconciliation after the churn: counters equal the sums over Request facts (invariant 13).
