# 0014 — ORM-only data access: increment-then-verify

**Status:** Accepted (project owner, 2026-11-30) — supersedes the mechanism of [ADR 0013](0013-concurrency-protocol.md); the lock order, READ COMMITTED isolation, and retry policy stand unchanged.

**Context:** ADR 0013 ran the checks as parameterized raw SQL because the ORM cannot express column-to-column WHERE arithmetic (`reserved + allocated + q ≤ total`) or `SELECT … FOR UPDATE`. The project owner prefers ORM statements everywhere in application code.

**Decision:** All application data access is Prisma ORM — no raw SQL in code; migrations remain SQL by nature. The reservation primitive becomes **increment-then-verify**: an unconditional `updateMany` increment takes the row lock, a read-back in the same transaction sees the uncommitted state, and an invariant violation throws — rolling the transaction back. The status-preconditioned guard is `updateMany({ where: { status: 'Reserved', … } })`; count 1 wins the transition, count 0 means a terminal state or a lost race. Contract serialization comes from incrementing the quota usage row first. The sweep's single-executor gate becomes a **`worker_lock` lease table** — CAS on `lockedUntil`; a dead instance's lease simply expires — replacing the PostgreSQL advisory lock.

**Alternatives:** Keep raw-SQL guards (rejected by the project owner: reviewability and uniform style outweigh one-statement elegance). SERIALIZABLE isolation with optimistic ORM writes (rejected: retry storms for the same guarantees the row locks already give).

**Consequences:** One extra read per touched row; doomed submits briefly hold locks before rollback (comparable churn to the failing guard). Every invariant, lock order, isolation level, retry bound, and race outcome is unchanged — the test suite in [testing strategy](../testing/strategy.md) is unaffected. Design-doc wording shifts from "guarded statement" to "status-preconditioned update" and "increment-then-verify". See [allocation algorithm](../design/allocation-algorithm.md) and [concurrency](../design/concurrency.md).
