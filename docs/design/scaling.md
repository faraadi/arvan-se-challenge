# Scaling & Production Evolution

The challenge asks this document to show how the system develops in a real environment. v1 is deliberately small — one PostgreSQL database, no Redis, no queue, no Kubernetes. That is a choice, not a limitation: every component the system would ever need at scale has a designated place to arrive, and most growth stages are already unlocked by decisions made for correctness, not for scale. This is an international service by design — a new region anywhere in the world is a row of reference data in the logical model (the seed already carries two regions; a third is an insert). The physical side of a new region — routing, deployment, replication — belongs to the stages below, not to v1.

## Where v1 stands

```mermaid
flowchart LR
    C[Customer automation / panel / internal services] --> A[App — N instances, safe in parallel]
    A -->|all writes, guarded| P[(PostgreSQL — all state:\ncatalog, capacity, contracts,\nrequests, events, sweep lease)]
    A -->|advisory reads| P
```

One database holds all the truth (AGENTS.md §7.2). The app layer is already multi-instance: every transition is a guarded update and the sweep takes turns via the `worker_lock` lease, so the correctness paths are instance-safe — proven by plan 006's redundant-run and lease-arbitration tests. One caveat stays on the books: the in-memory throttler is per-instance (ADR-0016), a documented approximation until a shared store is justified. The honest ceiling is the database itself — one write path, one box to make highly available.

## What earlier decisions already give us

| # | The gain | Where it comes from |
|---|---|---|
| 1 | A request only ever touches one region — so splitting by region later needs no cross-region transactions | ADR 0002 + the schema (`regionId` on the request) |
| 2 | Capacity views are "just for reading" — copies and caches of them can lag without harming correctness | Invariant 3: the authoritative check lives in the submit transaction |
| 3 | Lock contention stays local to a pool — a GPU rush queues on the GPU row, not the storage row. (The database *instance* is still shared: CPU, I/O, connections. Pool isolation is logical, not physical.) | The `(resource, region)` capacity row (ADR 0001) |
| 4 | Over-allocation is refused by the database itself. The capacity CHECK is the enforcement ([ADR 0014](../decisions/0014-orm-only-increment-then-verify.md), owner clarification): an increment that would exceed `total` aborts at the constraint, the submit service maps the violation to `INSUFFICIENT_CAPACITY` outside the failed transaction — proven live in the plan-002 review's constraint test | The capacity CHECK + plan 002 |
| 5 | The app's correctness paths are instance-safe | Guarded transitions + the `worker_lock` lease (ADR 0014), plan 006 tests |
| 6 | The list pagination style survives monthly table splits — necessary for partitioning, though not sufficient (see stage 2) | Keyset cursors on `(createdAt, id)` (ADR 0015) |
| 7 | Only two tables ever grow in row count — requests and events. Events are append-only; request rows are never deleted and stay queryable forever, but their status changes in place — the distinction matters for partitioning and archival | The schema; retention pinned by ADR 0019 |
| 8 | The reconciliation script is the seed of a health-check job | `pnpm reconcile` + invariant 13 |

## Where it hurts first — and what each pain reopens

| Pain | When it shows | First responses | If it keeps growing | Decision it reopens |
|---|---|---|---|---|
| A scarce pool is one row everyone queues on | Sustained queueing on a hot pool | **Measure first** — lock waits, transaction duration, connection-pool sizing; shorten the write path; add product capacity | Split the hot pool into sub-pools — a real architectural decision with real costs: fragmentation can reject requests while capacity sits free in a sibling pool, and rebalancing between sub-pools reintroduces cross-row coordination. Last resort, not a first fix | The row-level capacity CHECK (invariant 1) becomes a partial-sum check |
| Customers poll us (no push — owner decision) | Read volume grows with automation clients | Read replicas — the views are advisory, lag is harmless | Short-TTL cache, then ETag | At extreme volume, revisit no-push (ADR 0004) with a new ADR |
| The two big tables grow | Size, index bloat, backup weight | Monthly range partitions — see stage 2 for what that truly reopens | Archive cold months to storage | ADR 0019 (retention/archival); the `maxPerCustomer` COUNT becomes a maintained counter (ADR 0013's trade inverts — reconciled by the existing job) |
| One database writes | Write ceiling reached | Read replicas for the read share, database HA (below) | Split the write core by region — stage 3 | — |
| Quotas count across regions today | The region split happens | Per-region grants — below | — | ADR 0006's cross-region ceiling clause |

Note: the 30/min submit throttle bounds each *customer's* storm on a hot pool; aggregate demand across customers still lands on the same row — the queue is the price of never overselling.

## The quota model after the region split

**Owner ruling (2026-12-01): contracts carry per-region grants plus a global total — both cases covered.**

- **Hard gate: the per-region grant.** The submit transaction checks the region's ceiling exactly as today — the same single-row guard, region-scoped. No cross-region transaction is ever created.
- **Soft global total.** The soft global limit is an explicitly *eventual* constraint: temporary overshoot is accepted in exchange for regional write independence. It is summed across regions by the monitoring job (the reconciliation-script pattern, feeding the drift gauge) and alerts as usage approaches the total — watched, never gated, because a hard global gate would need a cross-shard transaction the design refuses.
- **Budget-split mode,** for customers needing strict global enforcement: the contract divides the total into fixed regional shares (they sum to the global number); changing a share is a contract change. Unused capacity in one share is not automatically available to another region — exactness trades away flexibility.

The symmetry is deliberate: across shards, the authoritative check stays local and the global view becomes advisory — exactly the pattern invariant 3 established for capacity views.

## The growth path — five additive stages

```mermaid
flowchart LR
    C[Customers worldwide] --> G[Global entry + catalog + contracts\n(replicated, read-mostly)]
    G -.replicates reference data.-> T[Region Tehran:\napp + own DB\ncapacity · requests · events]
    G -.replicates reference data.-> F[Region Frankfurt:\napp + own DB\ncapacity · requests · events]
```

| Stage | What we do | Why it is cheap — and what it truly costs | Reopened decisions |
|---|---|---|---|
| 1 — scale reads | Read replicas + a TTL cache for the capacity view | The views are advisory (gain 2). Replicas are read scale, **not** availability | none |
| 1½ — database availability | Primary + standby, automated failover, point-in-time recovery, tested restores, RPO/RTO targets | Pure ops on the current design — no code change. This comes *before* any sharding: a single database must first survive losing its box | none (ops runbook) |
| 2 — partition growth | Monthly range partitions on requests/events | Necessary groundwork exists: keyset pagination fits (gain 6), the sweep's partial index already separates hot from cold, the reconcile job exists (gain 8). **But PostgreSQL requires unique constraints to include the partition key:** the `(customerId, idempotencyKey)` backstop must be redesigned (a small directory table mapping `(customer, key)` → request, or a weaker composite), the FKs from snapshot and event rows must carry the partition key, and by-id lookups lose partition pruning | ADR 0013, ADR 0019, and the idempotency uniqueness backstop (ADR 0019's replay guarantee is unaffected — the app-level check stays) |
| 3 — split the write core by region | One database per region: capacity, requests, events; the lease becomes per-region rows (`sweep:tehran`); quotas become per-region grants + the soft global total | Requests never crossed regions (gain 1); the lease is a row, so per-region locks are just more rows. **To settle at that time, not designed now:** region routing and request affinity; the single owner of contracts and how grant changes replicate (a region may briefly act on a stale grant — accepted, same advisory pattern, alerted on divergence); idempotency-key ownership (region-scoped or a central directory); behavior when a region is cut off; data migration | ADR 0006 (quota model above); ADR 0019 (idempotency scope) |
| 4 — extract services | Catalog (read-mostly) first, then the region-local write core, then contracts | The module boundaries are already the service boundaries — extraction turns an interface into a network contract, not a rewrite | none new; ADR 0004's pollers keep working across every boundary |

## Numbers — rough, honest

These are order-of-magnitude estimates, not benchmarks; measure before acting on any of them.

- A capacity-row update is a sub-millisecond statement, so a single pool serves on the order of a few hundred writes per second — dependent on transaction shape, bundle width, lock waits, and hardware. Pools are independent rows, so the system's ceiling is the *hottest* pool, not the sum.
- 1,000 automation clients polling every 30 seconds is ~33 advisory reads per second — comfortable for one replica.
- A request costs a few KB all-in (the row, its snapshot lines, its events): a million requests is a few gigabytes. Partitioning is comfort, not an emergency.
- The 15-minute TTL bounds each hold's *lifetime*; the live `RESERVED` set is arrival-rate × TTL — small at challenge scale, worth watching at scale. The partial sweep index touches only that slice, so expiry stays cheap as history grows.

## Deliberately not added — each with its trigger

| Component | Add it when… |
|---|---|
| Redis | The capacity-view cache must be shared across many instances **and** replicas alone stop being enough |
| Kafka / outbound events | Polling volume measurably dominates the load — the documented trigger to revisit no-push (ADR 0004) |
| Kubernetes machinery | Instance count grows past a handful, or multi-region deploys need orchestration |
| A waitlist | An owner-approved fairness policy exists — until then, first-come-first-served stands (ADR 0012) |

## What this means

v1 picks the smallest system that is correct: one database, guarded statements, leases, and event logs — with the seams for replicas, failover, partitions, region shards, and services already cut by the design decisions above. Scaling this system is a sequence of additions along those seams, each with a trigger, each reopening only the decisions this document names.
