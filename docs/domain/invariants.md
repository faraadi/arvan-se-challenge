# Business Invariants

The rules the system must hold true under all concurrency and failure conditions. Each is stated to be testable, with its enforcement point. These are non-negotiable (AGENTS.md §6); every one maps to a required test scenario (see the testing document). Follows the [glossary](glossary.md), [entities](entities.md), [product & contract model](product-and-contract-model.md), and ADRs [0001](../decisions/0001-bundle-based-products-resource-level-capacity.md)–[0011](../decisions/0011-charging-extension-wallet-in-same-datastore.md).

## Capacity

1. **No over-allocation, by construction.** Per (Resource, Region): `reserved + allocated ≤ total`, and every counter is non-negative. Enforced as database constraints and by the reservation transaction — increment-then-verify ([ADR 0014](../decisions/0014-orm-only-increment-then-verify.md)) — not by application-level read-check-write alone.
2. **All-or-nothing across the bundle.** A Request reserves every resource in its Product's bundle atomically, or nothing. Partial Reservations never exist (AGENTS.md §7.4, satisfied at the bundle level per ADR 0002).
3. **Availability reads are advisory.** The authoritative check happens inside the reservation transaction, at submit time.

## Quota & sales policy

4. **Quota is race-free.** `current usage (reserved + allocated) + requested quantity ≤ ceiling` at submit, enforced inside the submit transaction on the serialized Quota row.
5. **Contracts are an allowlist.** No Quota row → the Product is unavailable to that customer.
6. **Contract reductions are grandfathered.** Lowered ceilings or lowered `maxPerCustomer` never force-release existing Reservations, Allocations, or Active Requests; only new Requests are checked against current values.
7. **All sales and contract gates are transactional.** `quantity % increment == 0`, `quantity ≤ maxPerRequest`, and Active-Request count `< maxPerCustomer` (when set) are evaluated inside the same submit transaction that reserves — no gate is checked outside it. `quantity ≥ 1` is boundary validation ([ADR 0009](../decisions/0009-persisted-rejection-outcomes.md)): malformed payloads never create a Request row.

## Request lifecycle

8. **A Reservation is released at most once.** The transition out of Reserved happens exactly one way — Confirm xor Cancel xor Expiry — guarded by a status-preconditioned update; only the winner adjusts counters, in the same transaction. There is no path that releases twice.
9. **Terminal states are immutable.** No Confirm after Expiry or Cancel; no transition ever leaves a terminal state (Confirmed, Cancelled, Expired, Rejected).
10. **Retries are safe.** Same Idempotency Key + same payload → the original Request is returned; a retry never creates a second logical Request or reserves twice. Same key + different payload is rejected as a conflict.
11. **The expansion snapshot is immutable.** RequestResource rows are written once at creation and never modified — they remain the source of truth for what a Reservation or Allocation owes, even if the Product's bundle later changes.

## Recovery & audit

12. **Restarts and repeated runs are harmless.** Worker restarts, retries, and redundant scheduled executions never corrupt counters or duplicate side effects: every transition is a status-preconditioned update that makes re-execution a no-op.
13. **Counters reconcile against facts.** Capacity and QuotaUsage counters can be reconciled against Request/RequestResource records at any time; a reconciliation check must be part of the test suite.
14. **The database explains itself.** Every transition writes exactly one Request Event, append-only. After any failure — including infrastructure downtime and recovery — the state of every Request is explainable and inspectable from the database alone.

## Enforcement note

Invariants 1–3 and 8–14 are structural: they hold because of how transitions are designed (atomic increments verified inside the transaction, status-preconditioned updates, append-only records), not because of careful calling code. The design documents must keep it that way — a future change that moves a check outside its transaction violates this document and requires an ADR superseding the affected invariant.
