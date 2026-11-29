# 0006 — Quota contract semantics: allowlist, maxPerCustomer, grandfathered reductions

**Status:** Accepted (project owner, 2026-11-27)

**Context:** The challenge requires contract-based limits on product usage. Contracts can be granted, sized, and later reduced. Three questions: what a missing contract row means, whether request *count* is capped in addition to usage quantity, and what happens to existing Requests when a contract is reduced.

**Decision:** One Quota row per (customer, product) is the contract: `ceiling` caps usage in product units (reserved + allocated), and the optional `maxPerCustomer` caps the count of Active Requests (Confirmed + Reserved; null = no cap). No Quota row means the Product is not available to that customer — contracts are an allowlist. Reductions are grandfathered: lowered ceilings or caps never force-release existing Reservations, Allocations, or Active Requests; only new Requests are checked against current values, inside the submit transaction.

**Alternatives:** Missing row = unlimited access (rejected: any customer could order anything). Force-releasing state to satisfy reduced contracts (rejected: revokes granted capacity retroactively). Quantity-only or count-only caps (rejected: each prevents a different abuse — hoarding in units vs. hoarding in request count).

**Consequences:** Customers may legitimately stand above current contract values until their state drains naturally. Enforcement is concurrency-safe on the Quota row (invariants 4–7). See [product & contract model](../domain/product-and-contract-model.md).
