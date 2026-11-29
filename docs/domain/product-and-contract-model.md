# Product & Customer Contract Model

Sales rules for Products and contractual rules for Customers. Follows the [glossary](glossary.md), [entities](entities.md), [resource model](resource-model.md), and ADRs [0001](../decisions/0001-bundle-based-products-resource-level-capacity.md), [0002](../decisions/0002-single-product-requests.md), [0006](../decisions/0006-quota-contract-semantics.md), [0009](../decisions/0009-persisted-rejection-outcomes.md).

## Sales Policy (per Product)

| Parameter | Meaning | Rules |
|---|---|---|
| `increment` | minimum orderable step, in base units | required, ≥ 1; Discrete Products use 1 |
| `maxPerRequest` | maximum quantity a single Request may ask for | required, ≥ increment; enforced regardless of customer |

Submit-time gates for a Request (product P, quantity Q, customer C, region R), in order:

1. P is active, offered in R (ProductOffering), and capacity pools exist for every resource in P's bundle
2. Q ≥ 1, Q is a multiple of P.increment, and Q ≤ P.maxPerRequest
3. C has a Quota row for P — no row means the Product is unavailable to C
4. If the contract sets `maxPerCustomer`: C's **Active Requests** (Confirmed + Reserved) for P are fewer than the cap
5. Current quota usage + Q ≤ the contract ceiling
6. Every resource in P's bundle has Availability ≥ Q × per-unit quantity

Each failed gate maps to one structured **rejection reason code**, stored on the Rejected Request ([ADR 0009](../decisions/0009-persisted-rejection-outcomes.md)). Codes are domain outcomes, not transport errors: a well-formed submission that references a real Product and Region always persists one of them. Both outcomes consume the **Idempotency Key**: a replay of a Rejected Request returns the original Rejected outcome, and a customer wanting different terms must submit a new Request with a new key.

| Gate | Codes |
|---|---|
| 1 | `PRODUCT_INACTIVE`, `NOT_OFFERED_IN_REGION`, `CAPACITY_POOL_MISSING` — the last is a system misconfiguration to flag for operators |
| 2 | `QUANTITY_NOT_MULTIPLE`, `EXCEEDS_MAX_PER_REQUEST` |
| 3 | `NO_QUOTA_ROW` |
| 4 | `ACTIVE_REQUEST_CAP_REACHED` |
| 5 | `QUOTA_CEILING_EXCEEDED` |
| 6 | `INSUFFICIENT_CAPACITY` |

Quantity ≥ 1 is boundary validation, not a domain outcome: a Request for zero or a negative quantity is payload-level and never creates a Request row. Wire names are pinned in the API contract.

## Product availability (offering)

A Product is orderable in a Region only if all of these hold:
- the Product is active,
- it is offered there (ProductOffering exists),
- capacity pools exist for every resource in its bundle.

Deactivating a Product stops **new** Requests. Existing Reservations and Allocations are untouched — they were granted under the policy at their time.

## Quota (the Customer contract)

One Quota row per (customer, product) — the contract's grant of a Product, across all Regions — carrying two knobs:

- `ceiling` — usage cap in product units; usage = reserved + allocated (maintained counters, see [entities](entities.md))
- `maxPerCustomer` — optional cap on the customer's **Active Requests** for the Product; null = no cap

- **No Quota row = the Product is not available to that customer.** Contracts are an allowlist — a customer cannot order what the contract does not grant ([ADR 0006](../decisions/0006-quota-contract-semantics.md)).
- **Reductions are grandfathered:** existing Reservations and Allocations stand above a lowered ceiling, and Active Requests stand above a lowered `maxPerCustomer`; only new Requests are checked against current values at submit time. The system never force-releases customer state to satisfy a reduced contract ([ADR 0006](../decisions/0006-quota-contract-semantics.md)).
- Enforcement is concurrency-safe: all per-(customer, product) checks serialize on the Quota row inside the submit transaction (lock-ordering and deadlocks are covered in the concurrency design document). The Active-Request count is evaluated inside the same transaction; its backing mechanism (maintained counter vs count under the row lock) is decided in the design phase.

`maxPerCustomer` is a contract parameter stored in the Quota row, per (customer, product) ([ADR 0006](../decisions/0006-quota-contract-semantics.md)): the maximum number of a customer's **Active Requests** — **Confirmed** (in use) or **Reserved** (not yet finalized) — for that Product. Cancelled, Expired, and Rejected never count. A new Request is rejected when the cap is reached; null = no cap. It complements `ceiling`: the ceiling caps quantity in product units, `maxPerCustomer` caps request count.

## Where the challenge's rules land

| Challenge statement | Where it lives |
|---|---|
| "Some resources are divisible, some are offered as independent units" | `increment` per Product ([resource model](resource-model.md)) |
| "Sales limits of some products differ from others" | `maxPerRequest` per Product |
| "Each customer has contract-based limits on product usage" | Quota row: `ceiling` (units) + `maxPerCustomer` (active request count) |
