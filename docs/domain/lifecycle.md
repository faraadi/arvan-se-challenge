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

## Future extension (designed, not in v1): releasing a Confirmed request

`Confirmed → Released`: `allocated` −= q on capacity and quota, a new terminal status, one event; freed **Availability** is immediately re-reservable. Deferred because its trigger — the customer's service actually being torn down — comes from the downstream provisioning system, outside our boundary ([ADR 0003](../decisions/0003-services-are-not-modeled.md)); v1 has no inbound channel for it. The API sketch (an internal/provisioning-facing route) is designed in the API document. When implemented, the glossary **Release** generalizes to "returning reserved *or allocated* capacity."
