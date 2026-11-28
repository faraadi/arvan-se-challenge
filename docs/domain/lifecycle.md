# Request Lifecycle

States, transitions, and their exact semantics. Follows the [glossary](glossary.md), [entities](entities.md), [product & contract model](product-and-contract-model.md), and [invariants](invariants.md). Status names here are the canonical values used in code and database.

## States

| Status | Meaning | Holds capacity | Terminal |
|---|---|---|---|
| **Reserved** | Request accepted; **Reservation** holds capacity until **Expiry** | yes (`reserved` counters) | no |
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
| ∅ → Rejected | Customer | any submit gate fails | none — nothing held | `rejected` |
| Reserved → Confirmed | Customer | status precondition `WHERE status = 'Reserved'` | capacity and quota: `reserved` −= q, `allocated` += q | `confirmed` |
| Reserved → Cancelled | Customer | same precondition | capacity.`reserved` −=; quota.`reserved` −= | `cancelled` |
| Reserved → Expired | System | same precondition **and** `expiry ≤ now` | capacity.`reserved` −=; quota.`reserved` −= | `expired` |

## Rules

### Creation is atomic — no initial status

> **Decision — no initial status (project owner, 2026-11-29).** Creation resolves in a single transaction: gates checked, bundle reserved, snapshot written, event recorded. The first observable status is **Reserved** or **Rejected**. A pre-Reserved state would only earn its keep if reservation were asynchronous — it is not.

Business rejection is *persisted* (Rejected, with reasons). An infrastructure failure during creation rolls the whole transaction back — no Request exists; the client retries with the same **Idempotency Key**.

### No Failed status

> **Decision — no Failed status (project owner, 2026-11-29).** Failed transitions are transactional no-ops: the Request keeps its prior status. A transient Confirm failure leaves the Request Reserved — hold intact, retry-safe. An outage spanning the Expiry is resolved by the sweep → Expired, with the event explaining it. A Failed state has no coherent capacity semantics: releasing its hold would punish customers for transient blips; keeping it would break the terminal-state model. Poisoned states (bugs, not blips) are an operational concern — observability and reconciliation — not a customer lifecycle status.

### Only Reserved is mutable; terminals reject everything

- Every transition is guarded by the status precondition. Repeats, retries, concurrent duplicates, and redundant sweeps are no-ops with deterministic outcomes — no repeat ever causes a second effect (invariants 8 and 12).
- **Terminal statuses: Confirmed, Cancelled, Expired, Rejected.** Any update attempt on a terminal Request is rejected with **409 Conflict**, response body carrying the current status. No exceptions — including repeating the action that produced the terminal state.
- Creation replay is a separate mechanism, not a transition: same Idempotency Key + same payload → the original Request and its current status are returned (invariant 10); same key + different payload → conflict.

### Expiry

- Hold TTL: system default from configuration (default **15 minutes**); optional per-request override **downward only** (`holdTtlSeconds ≤ default`).
- Enforced two ways with the same guarded statement — **lazy check on read** and **periodic sweep** by the expiration worker — so enforcement is safe with multiple instances and after restarts.
- Expired Requests remain queryable forever (history requirement).

## Reservation mechanics

### The Reservation guarantee

While a Request is Reserved, its bundle quantities are:

- **exclusive** — unavailable to every other customer; no other Request can reserve or allocate them
- **bounded** — the hold ends at the latest at Expiry
- **quota-counted** — toward the contract ceiling (`reserved` usage) and as an **Active Request** toward `maxPerCustomer`

The guarantee covers **capacity**, not service creation: what the customer builds with the capacity afterwards is downstream and outside our boundary ([ADR 0003](../decisions/0003-services-are-not-modeled.md)).

### The expiry race

A customer may Confirm at 14:59.99 while the sweep runs at 15:00. Both transitions are guarded by the same status precondition, so **exactly one wins and the other no-ops** — the sweep silently, the customer deterministically (Confirm succeeds, or 409 carrying the new terminal status). The lazy check on read uses the same guard and joins the same race safely. No double effects, no manual arbitration.

### Expiration after downtime

After an outage, the sweep faces a backlog of stale Reserved Requests. It drains them in batches with the same guarded statement: requests that expired *during* the outage become Expired with their true deadlines, and their capacity and quota return immediately as Availability. Every drain is visible in the event log, so the recovery is explainable after the fact. Missed or repeated sweep runs are safe (invariant 12) — nothing needs manual cleanup.

### Time & clocks

> **Decision — time rules (project owner, 2026-11-29).** The expiry race and all time arithmetic are timezone-immune by construction:
> 1. **All timestamps are absolute instants** — `timestamptz` in UTC, never naive local times; the database session timezone is pinned to UTC for deterministic rendering.
> 2. **Expiry is evaluated by the database** — `expiry ≤ now()` runs in SQL against the DB clock. One clock authority: application instances with skewed clocks or different time zones decide nothing about correctness.
> 3. **Clients send durations, never wall-clock times** — the API takes `holdTtlSeconds`; the system computes `expiry = now() + ttl` in the same clock domain.
>
> Follow-ups land in later topics: database schema (timestamptz columns, UTC session, `TZ=UTC` containers) and API (timestamps serialized as UTC RFC 3339).

## Future extension (designed, not in v1): releasing a Confirmed request

`Confirmed → Released`: `allocated` −= q on capacity and quota, a new terminal status, one event; freed **Availability** is immediately re-reservable. Deferred because its trigger — the customer's service actually being torn down — comes from the downstream provisioning system, outside our boundary ([ADR 0003](../decisions/0003-services-are-not-modeled.md)); v1 has no inbound channel for it. The API sketch (an internal/provisioning-facing route) is designed in the API document. When implemented, the glossary **Release** generalizes to "returning reserved *or allocated* capacity."
