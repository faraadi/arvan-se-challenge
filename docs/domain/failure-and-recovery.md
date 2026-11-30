# Failure & Recovery

How the system behaves when things break, and how it stays explainable afterwards. The scenarios come from the operating realities the challenge states (AGENTS.md §4.1); the mechanisms are defined in [lifecycle](lifecycle.md), [allocation](allocation.md), and [invariants](invariants.md). This document collects them into one view and records where recovery relies on structure rather than on a recovery mechanism.

## There are no resumable jobs in v1

Every state change is one guarded database transaction ([ADR 0007](../decisions/0007-single-transaction-request-lifecycle.md)). The Request status is the durable resume state: after any break, recovery means reading the status and acting again. Customer-initiated transitions are retried by the customer; the stateless expiration sweep is the backstop. No job table, no checkpoint, no queue, and no intermediate status are needed.

This is why a break in the middle of Confirm — a database outage, a network failure, a deployment restarting the process — cannot leave a half-confirmed Request. Nothing durable happens between the start and the end of the transaction: the Request is either still Reserved (nothing happened) or Confirmed (everything happened), and the guard tells which on the next attempt.

## Submit failures are outcomes, not transport errors

A well-formed submission — parses, is correctly typed, references a real Product and Region — always produces a persisted outcome: Reserved, or Rejected with a structured reason code ([product & contract model](product-and-contract-model.md)); either way the Idempotency Key is consumed. Payload-level problems never reach the domain; they are boundary validation owned by the API contract.

## Two lanes: blips and bugs

| Lane | Examples | Handling |
|---|---|---|
| **Blip** — transient failure | dropped connection, deadlock victim, brief database outage | the transaction rolls back; the prior status is kept; retry is safe and deterministic |
| **Bug** — corrupted state | counters drifted by a defect | never a customer status; surfaced and repaired by reconciliation and observability |

A Failed status was deliberately rejected for the same reason ([lifecycle](lifecycle.md)): it has no coherent capacity semantics. Blips are transactional no-ops; bugs are an operational concern, outside the customer lifecycle.

## Scenario catalog

| Challenge reality | System behavior | Recovery and explanation |
|---|---|---|
| Capacity seen, gone by submit | Availability is advisory; the authoritative check runs inside the submit transaction | Rejected with `INSUFFICIENT_CAPACITY`; persisted and queryable |
| Customer retries with an unknown outcome | same Idempotency Key + same payload returns the original Request | one logical Request; no second Reservation (invariant 10) |
| Confirm committed, reply lost | the retry reports the current terminal status | the effect happens once; the status explains the outcome |
| Workflow started, never finished | the Reservation is bounded by Expiry | the System releases; Expired stays queryable |
| Crash or deployment mid-transaction | the transaction rolls back; the prior status is kept | no partial Reservation; the database is the sole authority |
| Database outage, then recovery | in-flight transactions fail cleanly; no partial state is left behind | the status is the resume state; retries are safe |
| Reservations expired during an outage | the sweep drains the backlog with true deadlines | capacity returns immediately; each event shows the true expiry time |
| Sweep restarted, run twice, run concurrently | the status precondition makes repeats no-ops | invariant 12; nothing needs manual cleanup |
| Transient Confirm failure | no-op; the Request stays Reserved | retry-safe by the status guard |
| Poisoned state (a bug, not a blip) | never a customer status | observability and reconciliation (invariant 13) |

## Money and failure

With the charging extension ([allocation](allocation.md)), capture shares the Confirm transaction. A break cannot separate the charge from the confirmation: either the customer is Confirmed and charged, or neither happened.

## UX safety net

Temporary interruptions must not cost a customer their Reservation, and losing one to Expiry must be cheap to recover from. Three protections, none changing lifecycle semantics:

1. **Blips are absorbed inside the request.** Bounded in-request retries on transient database errors (concurrency design) keep short interruptions from becoming customer-visible failures.
2. **The comeback is one call.** An Expired Request stays queryable with its full event timeline, and the customer can resubmit the same terms as a new Request with a new Idempotency Key ([lifecycle](lifecycle.md)); the API makes this a single documented operation.
3. **The deadline is visible.** Every Reserved Request exposes its Expiry time, so panels and customer automation can act before it passes (API contract).

Two protections are deliberately absent. **Auto-confirm** stays forbidden — the deadline releases, it does not finalize ([allocation](allocation.md)). And there is **no grace period** after an outage: Reservations whose Expiry fell during downtime expire with their true deadlines ([lifecycle](lifecycle.md)). A customer who never retries does lose the Reservation — that is the bounded guarantee the challenge requires. The system's promise is narrower: system hiccups are never the cause, and recovery costs one API call.

## Hand-offs to later topics

- **Concurrency design:** bounded in-request retries on transient database errors (deadlock victim / serialization failure), lock ordering, and deadlock handling.
- **API contract:** payload-level failures are boundary validation, never domain state; Expiry visibility and one-call resubmission are API obligations; rejection reason-code wire names are pinned there.
