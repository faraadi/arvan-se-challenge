# Allocation Algorithm

What each lifecycle transition computes, statement by statement, and in what order. The concurrency rules it relies on are in [concurrency](concurrency.md); the strategy it implements is first-come-first-served with no waitlist ([ADR 0012](../decisions/0012-first-come-first-served-allocation.md)). Follows the domain docs — [lifecycle](../domain/lifecycle.md), [invariants](../domain/invariants.md), [product & contract model](../domain/product-and-contract-model.md).

## The submit transaction

One transaction, steps in a fixed order. The first failing step decides the rejection reason code ([ADR 0009](../decisions/0009-persisted-rejection-outcomes.md)).

1. **Replay fast path.** Look up the Request by `(customer, Idempotency Key)`. Found → compare the payload hash: equal → return the original Request with its current status; different → report a conflict (invariant 10). Nothing else runs.
2. **Gates 1–2, plain reads, no locks.** Product active; ProductOffering exists for the Region; a Capacity pool exists for every bundle resource (`CAPACITY_POOL_MISSING` flags a misconfiguration); quantity is a multiple of the increment and within `maxPerRequest`.
3. **Lock the Quota row** — `SELECT … FOR UPDATE` on `(customer, product)` — the serialization point for all contract checks (invariant 4, [ADR 0013](../decisions/0013-concurrency-protocol.md)). Under the lock, evaluate gates 3–5: the Quota row exists; the COUNT of Active Requests is below `maxPerCustomer` when set; current usage + q ≤ ceiling.
4. **Contract-counter update.** Under the same lock, update the usage counters. The ceiling check is not a database constraint (grandfathering, ADR 0006) — the guarded submit check is the enforcement.
5. **Gate 6 — the guarded reservation primitive, per bundle resource in canonical (resource, region) order:**

   ```sql
   UPDATE capacity SET reserved = reserved + :q
   WHERE resource_id = :r AND region_id = :g
     AND reserved + allocated + :q <= total;
   ```

   Zero rows updated → `INSUFFICIENT_CAPACITY` → rejection path. The UPDATE is both the check and the write; there is no application-level read-check-write (invariant 1).

6. **Write the facts.** Insert the Request (`Reserved`, `expiry = now() + ttl`), its RequestResource snapshot, and the first RequestEvent. Commit.

**Funds seam ([ADR 0011](../decisions/0011-charging-extension-wallet-in-same-datastore.md)).** v1 implements no money logic, but the slot is fixed: the funds gate (Authorize) joins between the contract checks and the capacity guard, so capacity is taken only once funds are known good — and a rejection after authorization Voids it in the same transaction.

A submit rejected at a contract gate never touches capacity rows — contention stays local to the contract.

### The rejection path

One short transaction: insert the Request as `Rejected` with the reason code, insert the `rejected` event. No counter effects, no snapshot rows ([ADR 0009](../decisions/0009-persisted-rejection-outcomes.md)). The Idempotency Key is consumed either way.

## Transitions

Confirm, Cancel, and Expiry share one shape — a single guarded statement plus its counter effects and one event:

```sql
UPDATE request SET status = :to
WHERE id = :id AND status = 'Reserved';   -- Expiry adds: AND expiry <= now()
```

- **Confirm:** one row → capacity and usage counters shift `reserved −= q`, `allocated += q`.
- **Cancel / Expiry:** one row → `reserved −= q` on the same counters.

The shifts read the RequestResource snapshot, never the live bundle (ADR 0005). They need no availability guard — the Reservation already drew the quantities, and moving or returning them cannot violate `reserved + allocated ≤ total`; the CHECK constraints still protect non-negativity. Zero rows → the Request is in a terminal state; the caller learns its current status ([lifecycle rules](../domain/lifecycle.md)).

**Funds seam ([ADR 0011](../decisions/0011-charging-extension-wallet-in-same-datastore.md)).** When charging arrives, Capture joins the Confirm transaction after the status guard: Confirmed and captured commit together, or neither does.

## The expiry sweep

A periodic worker with a single-executor gate and a per-request claim loop ([ADR 0013](../decisions/0013-concurrency-protocol.md)):

1. **Gate.** Try a session-level advisory lock on a fixed application constant. Not acquired → another instance is sweeping; skip this cycle. The lock auto-releases when that instance's database session dies.
2. **Claim loop.** Repeat: select one expired candidate — `SELECT … WHERE status = 'Reserved' AND expiry <= now() … FOR UPDATE SKIP LOCKED LIMIT 1` — run the Expire transition in the same transaction, commit. No candidate → done. Locks are held per request only, so live traffic is never blocked behind a batch.
3. **Schedule.** A short interval from configuration (suggested default: 30 seconds). Missed or overlapping runs are harmless (invariant 12); after downtime the same loop drains the backlog with true deadlines ([lifecycle](../domain/lifecycle.md)).

The lazy expiry on read is the same guarded transition, run inline and best-effort.

## Availability view

Per (resource, region): `available = total − reserved − allocated`. A plain read, no locks, advisory only (invariant 3) — the authoritative check is the guarded statement inside the submit transaction.

## Hand-offs

- **Schema (topic 12):** CHECK constraints on capacity counters; the unique `(customer, Idempotency Key)` index; the `(customer, product, status)` index the Active-Request COUNT relies on; the physical shape of the contract row — [entities](../domain/entities.md) models Quota and QuotaUsage separately while [ADR 0013](../decisions/0013-concurrency-protocol.md) serializes on one Quota row; resolved by the [database schema](database-schema.md): one merged `quotas` row (project owner, 2026-11-30).
- **Testing (topic 15):** the concurrency scenario list in [concurrency](concurrency.md).
