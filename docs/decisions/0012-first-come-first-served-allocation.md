# 0012 — First-come-first-served allocation, no waitlist

**Status:** Accepted (project owner, 2026-11-30)

**Context:** Capacity is finite, and some products are scarce. When several Requests compete for the last available quantity, something must decide who gets it and what happens to the losers. Options: immediate first-come-first-served with rejection, a waitlist that automatically retries rejected Requests, or fair-share/priority scheduling.

**Decision:** Allocation is first-come-first-served, decided by transaction-commit order. The guarded capacity statement arbitrates: the first transaction that commits its reservation wins; every competing Request is Rejected with `INSUFFICIENT_CAPACITY` at submit time. There is no waitlist, no queue entity, and no automatic retry of Rejected Requests. A customer who still wants the capacity resubmits with a new Idempotency Key.

**Alternatives:** A waitlist with automatic promotion when capacity frees up (rejected: adds a queue and a promotion worker, makes Rejected non-terminal, and turns the customer's intent into the system's ongoing responsibility). Fair-share or priority scheduling (rejected: the challenge defines no priority policy; inventing one adds an ownerless rule).

**Consequences:** Submit has one synchronous, deterministic outcome. Rejected demand stays visible in the customer's history with its reason code, so capacity planning can read denied demand instead of a hidden queue. Under contention, losers must actively retry — covered by the one-call resubmission obligation in [failure & recovery](../domain/failure-and-recovery.md). See [allocation algorithm](../design/allocation-algorithm.md).
