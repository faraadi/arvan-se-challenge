# Allocation Rules

What Confirm means and what the resulting Allocation entitles. Follows the [glossary](glossary.md), [lifecycle](lifecycle.md), [product & contract model](product-and-contract-model.md), and ADRs [0002](../decisions/0002-single-product-requests.md), [0003](../decisions/0003-services-are-not-modeled.md), [0004](../decisions/0004-inbound-only-integration.md).

## Confirming

### Confirm never re-checks capacity or quota

The Reservation is the guarantee. Confirm's only guard is the status precondition — the transition shifts counters that are already exclusively held. Once a Request is Reserved, its Confirm cannot fail for capacity or quota reasons; the only ways it does not succeed are losing the expiry race or hitting a terminal-state conflict ([lifecycle rules](lifecycle.md)).

> **Decision — no automatic confirmation (project owner, 2026-11-29).** Unconfirmed Requests expire and release. The system never converts a Reservation into an Allocation on the customer's behalf: the deadline *releases*, it does not finalize.

### Requests are immutable

> **Decision — requests are immutable after creation, except status transitions (project owner, 2026-11-29).** Product, region, and quantity cannot change once a Request exists. A customer wanting different terms cancels while Reserved and submits a new Request; a Confirmed Request cannot be modified at all in v1. Status transitions are the only mutations a Request ever undergoes.

### Authorization

Only the owning Customer may Confirm — identified by the API-key stand-in today; production identity must come from a trusted authentication context (AGENTS.md §10).

## The Allocation

- **Exclusive and permanent in v1** — the allocated quantities belong to the customer until the future `Confirmed → Released` extension exists ([lifecycle, future extension](lifecycle.md)).
- **Quota-counted** — counted as `allocated` usage on the contract, and still an **Active Request** toward `maxPerCustomer`.
- **Grants capacity, not the service** — what the customer builds with the capacity is downstream and outside our boundary ([ADR 0003](../decisions/0003-services-are-not-modeled.md)). The downstream provisioning system learns about the Allocation by polling the Request's Confirmed status and event timeline ([ADR 0004](../decisions/0004-inbound-only-integration.md)) — there is no push from this system.
