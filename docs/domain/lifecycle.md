# Request Lifecycle

States, transitions, and their exact semantics. Follows the [glossary](glossary.md), [entities](entities.md), [product & contract model](product-and-contract-model.md), [invariants](invariants.md), and ADRs [0007](../decisions/0007-single-transaction-request-lifecycle.md) (single-transaction lifecycle) and [0008](../decisions/0008-expiry-time-rules.md) (expiry time rules). Status names here are the canonical values used in code and database.

## States

| Status | Meaning | Reserves capacity | Terminal |
|---|---|---|---|
| **Reserved** | Request accepted; capacity is reserved until **Expiry** | yes (`reserved` counters) | no |
| **Confirmed** | Customer confirmed; the Reservation became an **Allocation** | yes (`allocated` counters) | **yes** |
| **Cancelled** | Customer dropped the Request; Reservation released | no | **yes** |
| **Expired** | Expiry deadline passed; released by the System | no | **yes** |
| **Rejected** | A submit gate failed; nothing was ever held; reason recorded | no | **yes** |

## State machine

```
submit ──gates pass──▶ RESERVED ──Confirm──▶ CONFIRMED
   │                       │ │
   │                       │ └─Cancel──▶ CANCELLED
   └──gates fail──▶        └─Expiry────▶ EXPIRED
               REJECTED
```

## Transitions

Every transition is **one transaction**: status change, counter effects, and exactly one **Request Event** — all or none.

| From → To | Actor | Guard | Counter effects | Event |
|---|---|---|---|---|
| ∅ → Reserved | Customer | all six submit gates pass ([product & contract model](product-and-contract-model.md)) | capacity.`reserved` += q × per-unit, per bundle resource; quota.`reserved` += q | `reserved` |
| ∅ → Rejected | Customer | any submit gate fails; the failed gate's reason code is recorded ([product & contract model](product-and-contract-model.md)) | none — nothing held | `rejected` |
| Reserved → Confirmed | Customer | status precondition (`status = 'Reserved`) | capacity and quota: `reserved` −= q, `allocated` += q | `confirmed` |
| Reserved → Cancelled | Customer | same precondition | capacity.`reserved` −=; quota.`reserved` −= | `cancelled` |
| Reserved → Expired | System | same precondition **and** `expiry ≤ now` | capacity.`reserved` −=; quota.`reserved` −= | `expired` |

## Rules

### Creation is atomic — no initial status

Creation resolves in a single transaction ([ADR 0007](../decisions/0007-single-transaction-request-lifecycle.md)): gates checked, bundle reserved, snapshot written (Reserved only — a Rejected Request gets no snapshot rows; [entities](entities.md)), event recorded. The first observable status is **Reserved** or **Rejected**. A pre-Reserved state would only earn its keep if reservation were asynchronous — it is not.

Business rejection is *persisted* (Rejected, with a structured reason; [ADR 0009](../decisions/0009-persisted-rejection-outcomes.md)). An infrastructure failure during creation rolls the whole transaction back — no Request exists; the customer retries with the same **Idempotency Key**.

### No Failed status

There is no Failed status ([ADR 0007](../decisions/0007-single-transaction-request-lifecycle.md)). Failed transitions are transactional no-ops: the Request keeps its prior status. A transient Confirm failure leaves the Request Reserved — Reservation intact, retry-safe. An outage spanning the Expiry is resolved by the sweep → Expired, with the event explaining it. A Failed state would have no coherent capacity semantics: releasing its Reservation would punish customers for transient blips; keeping it would break the terminal-state model. Poisoned states (bugs, not blips) are an operational concern — observability and reconciliation — not a customer lifecycle status.

### Only Reserved is mutable; terminals reject everything

- Every transition is guarded by the status precondition. Repeats, retries, concurrent duplicates, and redundant sweeps are no-ops with deterministic outcomes — no repeat ever causes a second effect (invariants 8 and 12).
- **Terminal statuses: Confirmed, Cancelled, Expired, Rejected.** Any update attempt on a terminal Request is rejected with **409 Conflict**, response body carrying the current status. No exceptions — including repeating the action that produced the terminal state.
- Creation replay is a separate mechanism, not a transition: same Idempotency Key + same payload → the original Request and its current status are returned (invariant 10); same key + different payload → conflict.

### Expiry

- Reservation TTL: system default from configuration (default **15 minutes**); optional per-request override **downward only** (`reservationTtlSeconds ≤ default`).
- Enforced two ways with the same status-preconditioned transition — **lazy check on read and before customer actions** (confirm and cancel run the lazy expiry first, so a deadline-passed reservation is deterministically Expired — counters released — before the action reads it) and **periodic sweep** by the expiration worker (fixed 30-second cadence) — so enforcement is safe with multiple instances and after restarts.
- Expired Requests remain queryable forever (history requirement), and a customer can resubmit the same terms as a new Request under a new **Idempotency Key** — losing a Reservation costs one documented API operation, never a lost history.

## Reservation mechanics

### The Reservation guarantee

While a Request is Reserved, its bundle quantities are:

- **exclusive** — unavailable to every other customer; no other Request can reserve or allocate them
- **bounded** — the Reservation ends at the latest at Expiry
- **quota-counted** — toward the contract ceiling (`reserved` usage) and as an **Active Request** toward `maxPerCustomer`

The guarantee covers **capacity**, not service creation: what the customer builds with the capacity afterwards is downstream and outside our boundary ([ADR 0003](../decisions/0003-services-are-not-modeled.md)).

### The expiry race

A customer may Confirm at 14:59.99 while the sweep runs at 15:00. Both transitions are guarded by the same status precondition, so **exactly one wins and the other no-ops** — the sweep silently, the customer deterministically (Confirm succeeds, or 409 carrying the new terminal status). The lazy check on read uses the same guard and joins the same race safely. No double effects, no manual arbitration.

### Expiration after downtime

After an outage, the sweep faces a backlog of stale Reserved Requests. It drains them in batches with the same status-preconditioned transition: requests that expired *during* the outage become Expired with their true deadlines, and their capacity and quota return immediately as Availability. Every drain is visible in the event log, so the recovery is explainable after the fact. Missed or repeated sweep runs are safe (invariant 12) — nothing needs manual cleanup. The clock is never paused or extended for Reservations whose Expiry fell during an outage ([ADR 0008](../decisions/0008-expiry-time-rules.md)): they expire with their true deadlines — a grace period would weaken the bounded Reservation guarantee, require the system to diagnose outages, and invite abuse. Customer recovery is one resubmission.

### Time & clocks

The expiry race and all time arithmetic are timezone-immune by construction ([ADR 0008](../decisions/0008-expiry-time-rules.md)):

1. **All timestamps are absolute instants** — `timestamptz` in UTC, never naive local times; the database session timezone is pinned to UTC for deterministic rendering.
2. **Expiry is evaluated atomically in SQL against an application-supplied reference instant** — the guarded `updateMany` compares `expiry ≤ reference` in the database, but the reference is `new Date()` from the expiring instance, because ADR 0014 keeps application data access ORM-only and Prisma cannot express `now()` in a predicate ([ADR 0022](../decisions/0022-expiry-reference-instant-application-clock.md)). Consequence: instances must run NTP; clock skew shifts expiry timing by the skew. The database still arbitrates the transition atomically; it does not independently choose the reference instant.
3. **Customers send durations, never wall-clock times** — the API takes `reservationTtlSeconds`; the system computes `expiry = application now + ttl`.

Follow-ups land in later topics: database schema (timestamptz columns, UTC session, `TZ=UTC` containers) and API (timestamps serialized as UTC RFC 3339).

## Future extension (designed, not in v1): releasing a Confirmed request

`Confirmed → Released`: `allocated` −= q on capacity and quota, a new terminal status, one event; freed **Availability** is immediately re-reservable. Deferred because its trigger — the customer's service actually being torn down — comes from the downstream provisioning system, outside our boundary ([ADR 0003](../decisions/0003-services-are-not-modeled.md)); v1 has no inbound channel for it. The API sketch (an internal/provisioning-facing route) is designed in the API document. When implemented, the glossary **Release** generalizes to "returning reserved *or allocated* capacity."
