# Testing Strategy

Tests are part of the implementation, not a final activity (AGENTS.md §11). Runner: **Vitest** with `@nestjs/testing` for module graphs and `supertest` for end-to-end calls ([ADR 0017](../decisions/0017-project-tooling-and-style.md)).

## Toolchain

- **Vitest** for unit, integration, and e2e; supertest drives the HTTP surface.
- **Database:** real PostgreSQL for integration and e2e — a dockerized service locally, a GitHub Actions service container in CI. Migrate and seed once; each integration suite creates isolated fixtures and removes them in FK-safe order, so parallel suites never truncate shared seed rows.
- **Coverage:** v8 coverage with thresholds — **≥ 90% lines and branches over `src/app` and `src/lib`; CI fails below** ([ADR 0017](../decisions/0017-project-tooling-and-style.md)). Coverage matters, but the race suites are the real proof; the threshold keeps dead code out, the suites keep correctness in.

## Layers

| Layer | Scope | Database |
|---|---|---|
| Unit | every service, controller, and utility function ([ADR 0017](../decisions/0017-project-tooling-and-style.md)) | none — repositories mocked; controllers tested with mocked services |
| Integration | repositories and the increment-then-verify statements, the submit transaction wiring, the race matrix, recovery | real PostgreSQL |
| E2E | supertest against the full app; envelope asserted on every response | real PostgreSQL |

Unit scope in detail: services (business rules with mocked repositories), controllers (validation, ownership/ACL mapping, envelope mapping — no business logic to test there by design), utilities (bundle expansion, cursor encode/decode, TTL override validation, policy math, the state-machine transition table).

## The race matrix (from [concurrency](../design/concurrency.md))

| Race | Asserted outcome |
|---|---|
| Last-unit: N concurrent submits, one unit available | exactly one Reserved; the rest Rejected `INSUFFICIENT_CAPACITY` |
| Quota ceiling: N submits against the last headroom | the sum never exceeds the ceiling |
| `maxPerCustomer`: N concurrent submits at the cap | the count never exceeds the cap |
| Overlapping bundles sharing resources | no deadlock under the canonical order, no partial reservations |
| Confirm vs sweep at the Expiry deadline | exactly one transition; counters shift once |
| Repeated Confirm / Cancel / sweep on one Request | exactly one effect |
| Concurrent same-key submits | one Request; the loser replays or conflicts |
| One bundle resource short mid-transaction | full rollback — nothing held, no snapshot, no event |

## Recovery suite

- **Crash mid-transaction:** the connection is killed mid-submit — nothing persists; the same Idempotency Key retries cleanly.
- **Expiry after downtime:** pre-expired backlog drains with true deadlines; capacity returns immediately; events explain it.
- **Redundant sweeps and repeated runs:** no-ops (invariant 12).
- **Reconciliation after the churn:** both drift checks return zero ([schema](../design/database-schema.md)).
- **Constraint assertions:** a forced over-reserve fails on the CHECK constraint; negative counters are impossible — violations are asserted directly, not merely unobserved.

## Disciplines (project owner, 2026-11-30)

1. **No sleep-based tests.** Expiry tests insert pre-expired rows (explicit database state) instead of waiting out a TTL; races synchronize on transaction outcomes, never on timers.
2. **Invariant traceability** — every invariant in [invariants](../domain/invariants.md) maps to at least one named test:

| # | Invariant | Covered by |
|---|---|---|
| 1 | No over-allocation | last-unit race + CHECK-constraint assertion |
| 2 | All-or-nothing bundle | mid-bundle rollback test |
| 3 | Availability reads advisory | unit: view reads take no locks; e2e capacity view |
| 4 | Quota race-free | quota-ceiling race |
| 5 | Contracts are an allowlist | `NO_QUOTA_ROW` unit + integration |
| 6 | Grandfathered reductions | ceiling lowered below usage: existing stands, new submits rejected |
| 7 | Gates transactional | each gate has unit tests; cap and ceiling have race tests |
| 8 | Released at most once | repeated cancel/sweep; confirm-vs-sweep race |
| 9 | Terminal states immutable | repeated actions after terminal → 409, no effect |
| 10 | Retries safe | same-key replay (sequential + concurrent); payload-mismatch conflict |
| 11 | Snapshot immutable | bundle edited after Reserve → release returns the original quantities |
| 12 | Restarts harmless | crash mid-transaction; redundant sweeps |
| 13 | Counters reconcile | drift checks after the full churn suite |
| 14 | Database explains itself | every suite asserts event rows match transitions exactly |

## CI

GitHub Actions: lint + typecheck + unit on every push; integration + e2e with a PostgreSQL service container on the same run.
