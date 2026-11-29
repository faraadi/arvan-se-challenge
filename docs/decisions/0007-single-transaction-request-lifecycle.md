# 0007 — Single-transaction request lifecycle: no intermediate states, no resumable jobs

**Status:** Accepted (project owner, 2026-11-29)

**Context:** Submit could be asynchronous with an initial Pending status; failed transitions could be recorded as a Failed status; transitions could be modeled as multi-step jobs needing resume after crashes, releases, and outages. Each adds lifecycle states and recovery machinery that must stay correct under concurrent instances and restarts (AGENTS.md §7.5).

**Decision:** Every state change is one guarded database transaction — status precondition, counter effects, and exactly one Request Event, all or none. Submit is synchronous: the first observable status is Reserved or Rejected. Failed transitions are transactional no-ops that keep the prior status; there is no Failed status. The Request status is the durable resume state: customer-initiated transitions are retried by the customer with deterministic outcomes, and the stateless expiration sweep is the only background job. No job table, checkpoint, queue, or intermediate status exists.

**Alternatives:** A Pending/Processing initial status (rejected: nothing in the lifecycle is asynchronous). A Failed status (rejected: no coherent capacity semantics — releasing would punish customers for transient blips, keeping it would break terminality). Resumable allocation jobs (rejected: solves a problem single-transaction transitions do not have, and adds queue infrastructure without a requirement).

**Consequences:** A break mid-transition cannot leave a half-confirmed Request; retries and redundant runs are safe by the guards (invariants 8, 12). Poisoned state from bugs is an operational concern — reconciliation — never a customer status. See [lifecycle](../domain/lifecycle.md) and [failure & recovery](../domain/failure-and-recovery.md).
