# Core Entities

The entity model for the capacity allocation system, consistent with the [glossary](glossary.md) and ADRs [0001](../decisions/0001-bundle-based-products-resource-level-capacity.md), [0002](../decisions/0002-single-product-requests.md), [0003](../decisions/0003-services-are-not-modeled.md), [0004](../decisions/0004-inbound-only-integration.md), [0005](../decisions/0005-millicore-cpu-and-stored-expansion-snapshot.md), [0006](../decisions/0006-quota-contract-semantics.md). This is the business-level view: exact columns, constraints, and indexes are designed in the database schema document (design phase).

## Catalog & capacity

### Region
A location where products are offered. Every **Request** targets exactly one Region, and all capacity accounting is per (Resource, Region). Reference data: code, name, active flag.

### Resource
A raw resource category — CPU, RAM, storage, GPU, IP address, managed-service capacity — with its **Base Unit**. Reference data. Divisibility is *not* a Resource attribute: it is expressed through product Sales Policy increments (ADR 0001).

### Product
A catalog entry ordered in units, governed by its **Sales Policy** (minimum increment, maximum quantity per Request). Attributes: sku, name, active flag.

### ProductResource
One line of a Product's **Resource Bundle**: (product, resource, quantity consumed per product unit). A Product's bundle is the set of its lines — for example, VM-S = 2 vCPU + 4 GiB RAM + 50 GiB storage + 1 public IP.

### ProductOffering
(product, region): marks a Product as sold in a Region. A Request is valid only if its Product is offered in its Region. An explicit entity rather than a regions array on Product, for referential integrity in request validation and as a natural extension point should product policy ever differ per region.

### Capacity
(resource, region): the accounting row — `total` plus maintained counters `reserved` and `allocated`. **Availability** = total − reserved − allocated, and is advisory when read — the authoritative check happens inside the reservation transaction. The counters are derived/maintained state: non-negativity and `reserved + allocated ≤ total` are enforced as database constraints, and the counters must stay reconcilable against Request facts — a reconciliation test is required (AGENTS.md §9, invariant 13).

## Customers & limits

### Customer
An organization submitting **Requests**. Attributes: identifier and a **hashed** API key — the raw key is never stored ([ADR 0018](../decisions/0018-schema-conventions.md)) — acting as the identity stand-in; production identity must come from a trusted authentication context (out of scope per the challenge).

### Quota
(customer, product): the contract row granting the Product, across all Regions — carries the usage ceiling in product units, the optional `maxPerCustomer` cap on Active Requests (Confirmed + Reserved), and the maintained usage counters `reserved` and `allocated` (product units). Same discipline as Capacity: write-time guards, non-negativity, reconciliation against Request facts. A ceiling may change over a contract's life; reservations are guarded against the *current* ceiling at submit time. One merged row carries the contract knobs and the usage counters ([ADR 0018](../decisions/0018-schema-conventions.md)).

## The Request aggregate

The Request is the system's only aggregate root (ADR 0003); all state changes flow through its lifecycle (statuses are defined in the lifecycle document).

### Request
A Customer's bid for `quantity` units of a single Product in one Region (ADR 0002). Key attributes:
- customer, product, region, quantity
- status
- **Idempotency Key** (unique per customer) plus payload hash — replays return the original outcome
- **Expiry** timestamp for the Reservation
- structured rejection reason code (see [product & contract model](product-and-contract-model.md)), when the Request was rejected at submit time
- created/updated timestamps

All-or-nothing rule: reserving `quantity` units atomically reserves `quantity ×` each bundle resource, or nothing.

### RequestResource
(request, resource, quantity = request.quantity × per-unit). The expansion snapshot of a Request's resource draw, written once when the Request becomes Reserved and never modified ([ADR 0005](../decisions/0005-millicore-cpu-and-stored-expansion-snapshot.md)). It is the source of truth for what a Reservation or Allocation owes: release, expiry, and reconciliation read these rows directly instead of recomputing from the *current* bundle, so existing Reservations stay immune to later bundle edits and counters reconcile against stored facts. A Rejected Request gets no snapshot rows — it reserves nothing; the Request row itself (product, region, quantity, reason code) records what was asked ([ADR 0009](../decisions/0009-persisted-rejection-outcomes.md)).

### RequestEvent
Append-only transition record: request, from-status → to-status, actor, reason, occurred-at. Never updated or deleted. Powers status tracking, post-recovery explainability (challenge requirement; AGENTS.md §6), and the polling endpoint external systems use to follow a Request's timeline (ADR 0004). Actor: the Customer (creating, Confirm, Cancel) or the System (Expiry).

## Not modeled — by decision

| Concept | Rejected by | Reason |
|---|---|---|
| **Service** | [ADR 0003](../decisions/0003-services-are-not-modeled.md) | External concept; the boundary ends at Requests and Allocations |
| Request Item | [ADR 0002](../decisions/0002-single-product-requests.md) | Requests are single-product |
| Webhook Subscription / Delivery | [ADR 0004](../decisions/0004-inbound-only-integration.md) | Integration is inbound-only; external systems poll the API |
