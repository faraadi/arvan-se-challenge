# Allocation Algorithm

What each lifecycle transition computes, step by step, and in what order. All data access is ORM-only — the reservation primitive is **increment-then-verify** ([ADR 0014](../decisions/0014-orm-only-increment-then-verify.md)): an atomic increment takes the row lock, a read-back verifies the invariant inside the same transaction, and a violation throws — rolling everything back. The concurrency rules it relies on are in [concurrency](concurrency.md); the strategy is first-come-first-served with no waitlist ([ADR 0012](../decisions/0012-first-come-first-served-allocation.md)). Follows the domain docs — [lifecycle](../domain/lifecycle.md), [invariants](../domain/invariants.md), [product & contract model](../domain/product-and-contract-model.md).

## The submit transaction

One transaction, steps in a fixed order; the first failing step decides the rejection reason code ([ADR 0009](../decisions/0009-persisted-rejection-outcomes.md)). Lock order is global: contract row first, then capacity rows in canonical (resource, region) order ([ADR 0013](../decisions/0013-concurrency-protocol.md) — ordering unchanged).

1. **Replay fast path.** Look up the Request by (customer, Idempotency Key). Found → compare the payload hash: equal → return the original with its current status; different → conflict (invariant 10). Nothing else runs.
2. **Gates 1–2, plain reads, no locks.** Product active; ProductOffering exists for the Region; a Capacity pool exists for every bundle resource (`CAPACITY_POOL_MISSING` flags a misconfiguration); quantity is a multiple of the increment and within `maxPerRequest`.
3. **Reserve the contract row — increment-then-verify.** Atomically increment `quotas.reserved` by q (`updateMany`). The increment takes the row lock: every concurrent submit for the same (customer, product) serializes here. Read the row back — our uncommitted write is visible in-transaction — and evaluate gates 3–5: the row exists (no row → `NO_QUOTA_ROW`, nothing was incremented); the Active-Request COUNT is below `maxPerCustomer` when set; `reserved + allocated ≤ ceiling`. Any violation throws — the transaction rolls back and the increment vanishes.
4. **Gate 6 — reserve the bundle, per resource in canonical order.** For each (resource, region): increment `capacity.reserved` by q × per-unit, then read the row back as a defensive assertion. **Exhaustion surfaces from the database itself:** the capacity CHECK (`reserved + allocated ≤ total`) rejects the increment the moment it would over-allocate — a constraint error aborts the transaction — and the submit service catches it outside the failed transaction, mapping it to `INSUFFICIENT_CAPACITY` ([ADR 0014](../decisions/0014-orm-only-increment-then-verify.md) owner clarification). No application bug can over-allocate (AGENTS.md §6). The contract row has no CHECK (grandfathering, [ADR 0006](../decisions/0006-quota-contract-semantics.md)) — there the read-back is the enforcement.
5. **Write the facts.** Insert the Request (`Reserved`, `expiry = now() + ttl`), its RequestResource snapshot, and the first RequestEvent. Commit.

**Funds seam ([ADR 0011](../decisions/0011-charging-extension-wallet-in-same-datastore.md)).** v1 implements no money logic, but the slot is fixed: the funds gate (Authorize) joins between the contract checks and the capacity reservations, so capacity is taken only once funds are known good — and a rejection after authorization Voids it in the same transaction.

A submit rejected at a contract gate never touches capacity rows — contention stays local to the contract. The rejection path is one short transaction: insert the Request as `Rejected` with the reason code and the `rejected` event — no counter effects, no snapshot rows, the Idempotency Key consumed ([ADR 0009](../decisions/0009-persisted-rejection-outcomes.md)). Increment-then-verify makes rejections self-cleaning: every increment rolls back. Capacity exhaustion follows the same shape — the failed submit transaction has already aborted (constraint errors end a transaction), so the rejection insert always runs in its own fresh transaction ([ADR 0014](../decisions/0014-orm-only-increment-then-verify.md) owner clarification).

## Transitions

Confirm, Cancel, and Expiry share one shape — a **status-preconditioned update** plus counter shifts and one event, in one transaction:

- `updateMany({ where: { id, status: 'Reserved' } })` — Expiry adds `expiry ≤ now`, where `now` is the application-supplied reference instant ([ADR 0022](../decisions/0022-expiry-reference-instant-application-clock.md)). **Count 1 wins the transition; count 0 means a terminal state or a lost race** — the caller learns the current status ([lifecycle rules](../domain/lifecycle.md)).
- The winner shifts counters **in the global lock order — contract row first, then capacity rows**: `contracts` before `capacity` in every shape (submit, Confirm, Cancel, Expiry), quantities read from the RequestResource snapshot, never the live bundle ([ADR 0005](../decisions/0005-millicore-cpu-and-stored-expansion-snapshot.md)): Confirm moves `reserved −= q` / `allocated += q`; Cancel and Expiry return `reserved −= q`. The shifts need no availability check — the quantities are already exclusively held, and the CHECK constraints protect non-negativity.

**Funds seam ([ADR 0011](../decisions/0011-charging-extension-wallet-in-same-datastore.md)).** When charging arrives, Capture joins the Confirm transaction after the status precondition: Confirmed and captured commit together, or neither does.

## The expiry sweep

A periodic worker gated by the **`worker_lock` lease** ([ADR 0014](../decisions/0014-orm-only-increment-then-verify.md)) with a per-request claim loop:

1. **Lease.** CAS on the lease row: updateMany where `name = 'sweep'` and `lockedUntil ≤ now` → set `lockedUntil = now + lease`. Count 0 → another instance holds the lease; skip the cycle. A dead instance's lease simply expires — the next cycle takes over. No advisory locks, no process-local flags (AGENTS.md §7.5).
2. **Claim loop.** Repeat: select one candidate (status Reserved, expiry ≤ now, take 1), run the Expire transition in its own short transaction, commit. No candidate → end. Locks are held per request only, so live traffic is never blocked behind a batch.
3. **Schedule.** A fixed 30-second interval (`@Interval` in the worker; the cadence is a hardcoded owner decision, 2026-12-01 — it is not runtime-configurable). Missed or overlapping runs are harmless (invariant 12); after downtime the same loop drains the backlog with true deadlines ([lifecycle](../domain/lifecycle.md)).

The lazy expiry on read is the same status-preconditioned transition, run inline and best-effort.

## Availability view

Per (resource, region): `available = total − reserved − allocated`. A plain read, no locks, advisory only (invariant 3) — the authoritative check is the increment-then-verify inside the submit transaction.

## Hand-offs

- **Schema:** CHECK constraints on capacity counters (the backstop); the `worker_lock` lease table; the unique (customer, Idempotency Key) index; the (customer, product, status) index the Active-Request COUNT relies on; the merged `quotas` row.
- **Testing:** the concurrency scenario list in [concurrency](concurrency.md).
