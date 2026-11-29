# Allocation Rules

What Confirm means and what the resulting Allocation entitles. Follows the [glossary](glossary.md), [lifecycle](lifecycle.md), [product & contract model](product-and-contract-model.md), and ADRs [0002](../decisions/0002-single-product-requests.md), [0003](../decisions/0003-services-are-not-modeled.md), [0004](../decisions/0004-inbound-only-integration.md), [0010](../decisions/0010-confirmation-ownership-and-request-immutability.md), [0011](../decisions/0011-charging-extension-wallet-in-same-datastore.md).

## Confirming

### Confirm never re-checks capacity or quota

The Reservation is the guarantee. Confirm's only guard is the status precondition — the transition shifts counters that are already reserved exclusively for this Request. Once a Request is Reserved, its Confirm cannot fail for capacity or quota reasons; the only ways it does not succeed are losing the expiry race or hitting a terminal-state conflict ([lifecycle rules](lifecycle.md)).

Unconfirmed Requests expire and release. The system never converts a Reservation into an Allocation on the customer's behalf — the deadline *releases*, it does not finalize ([ADR 0010](../decisions/0010-confirmation-ownership-and-request-immutability.md)). With the charging extension below, auto-confirm would also charge an absent customer.

### Requests are immutable

Requests are immutable after creation, except status transitions ([ADR 0010](../decisions/0010-confirmation-ownership-and-request-immutability.md)). Product, region, and quantity cannot change once a Request exists. A customer wanting different terms cancels while Reserved and submits a new Request; a Confirmed Request cannot be modified at all in v1. Status transitions are the only mutations a Request ever undergoes.

### Authorization

Only the owning Customer may Confirm — identified by the API-key stand-in today; production identity must come from a trusted authentication context (AGENTS.md §10).

## The Allocation

- **Exclusive and permanent in v1** — the allocated quantities belong to the customer until the future `Confirmed → Released` extension exists ([lifecycle, future extension](lifecycle.md)).
- **Quota-counted** — counted as `allocated` usage on the contract, and still an **Active Request** toward `maxPerCustomer`.
- **Grants capacity, not the service** — what the customer builds with the capacity is downstream and outside our boundary ([ADR 0003](../decisions/0003-services-are-not-modeled.md)). The downstream provisioning system learns about the Allocation by polling the Request's Confirmed status and event timeline ([ADR 0004](../decisions/0004-inbound-only-integration.md)) — there is no push from this system.

## Charging on Confirm — designed extension, not v1

Payment and billing are out of scope for v1 (challenge document; AGENTS.md §4.3). This section records how a wallet attaches to the lifecycle without weakening the guarantees, so the evolution path is designed rather than improvised ([ADR 0011](../decisions/0011-charging-extension-wallet-in-same-datastore.md)). The money terms here — Authorize, Capture, Void — are extension-scoped and defined in this section; they are not v1 glossary terms.

In this extension the credit/wallet ledger lives in the same PostgreSQL database as the rest of the system — chosen over a separate wallet service to keep the whole confirmation (status change, counter shift, money) inside the single transaction that already exists: "one transaction is the whole truth" stays true, and Confirm still re-checks nothing.

Money follows the same lifecycle as capacity:

| Lifecycle point | Capacity (v1) | Money (extension) | Saga role |
|---|---|---|---|
| Submit | Reserve capacity | **Authorize funds** — the submit gates gain a funds gate | Compensatable; undo = **Void** |
| Confirm | `reserved` → `allocated` | **Capture** — the balance is deducted | Pivot; "Confirmed ⟺ captured" |
| Cancel / Expiry | Release (guarded, at most once) | **Void** — the authorization is returned; a no-op if it never ran | Compensation |

Guarantees:

- **No over-charge** — capture is idempotent per Request; a repeated Confirm cannot deduct twice, and Void rides the release guard, so a released Reservation can never be captured afterwards.
- **No under-charge** — capture commits in the same transaction as the Confirmed status: a break keeps both or neither.
- **No funds lost on abandonment** — an expired Reservation only ever held an authorization; Expiry voids it and nothing was captured.
- Rejected Requests never reach the money flow: no gate passing means no authorization.

Auto-confirm stays forbidden, and this extension makes the reason stronger: confirming a Reservation near Expiry on the customer's behalf would charge somebody who never confirmed.

A wallet in a separate service — a real cross-system saga with pending-capture state and reconciliation — is deliberately out of scope for this task. If it ever becomes the reality, it arrives as a new decision superseding this section.
