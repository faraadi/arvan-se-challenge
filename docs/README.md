# Project Documentation

Reference documentation for the capacity allocation backend (Arvan Cloud SE challenge).

## Reading order

1. [`AGENTS.md`](../AGENTS.md) — collaboration rules, engineering priorities, and governance
2. [`domain/glossary.md`](domain/glossary.md) — canonical business vocabulary; read this first
3. [`domain/entities.md`](domain/entities.md) — core entities
4. [`domain/resource-model.md`](domain/resource-model.md) — base units, integer accounting, capacity pools
5. [`domain/product-and-contract-model.md`](domain/product-and-contract-model.md) — sales policy and quota semantics
6. [`domain/invariants.md`](domain/invariants.md) — business invariants
7. [`domain/lifecycle.md`](domain/lifecycle.md) — states, transitions, reservation mechanics, expiry, future extensions
8. [`domain/allocation.md`](domain/allocation.md) — confirm rules, allocation ownership, charging extension
9. [`domain/failure-and-recovery.md`](domain/failure-and-recovery.md) — failure scenarios, recovery behavior, UX safety net
10. [`design/allocation-algorithm.md`](design/allocation-algorithm.md) — submit and transition algorithms, increment-then-verify, the expiry sweep
11. [`design/concurrency.md`](design/concurrency.md) — serialization points, lock order, deadlocks, multi-instance behavior
12. [`design/database-schema.md`](design/database-schema.md) — tables, columns, constraints, indexes, reconciliation
13. [`design/modules.md`](design/modules.md) — folder structure, module hierarchy, three layers, ownership, transaction wiring
14. [`design/api.md`](design/api.md) — REST contract, /v1/ versioning, response envelope, OpenAPI discipline, polling
15. [`testing/strategy.md`](testing/strategy.md) — Vitest layers, race matrix, recovery suite, coverage thresholds
16. [`design/observability.md`](design/observability.md) — the ops toolbox, rotating JSON logs, health, metrics, rate limiting
17. [`design/project-setup.md`](design/project-setup.md) — Node/pnpm, style, migrations & seed, Docker, CI, editor setup
18. [`design/scaling.md`](design/scaling.md) — growth stages with triggers, the quota model after the region split, numbers
13. Testing strategy — `testing/`
14. Decision records — `decisions/`, created as decisions are approved

## Structure

| Path | Purpose | Status |
|---|---|---|
| `domain/` | Business terminology, entities, rules, lifecycle, invariants | Glossary, entities, resource model, product & contract model, invariants, lifecycle, allocation, failure & recovery added — Phase 2 complete |
| `design/` | Architecture, allocation/concurrency, reliability, observability, scaling | [Allocation algorithm](design/allocation-algorithm.md), [concurrency](design/concurrency.md), [database schema](design/database-schema.md), [modules](design/modules.md), [API](design/api.md), [observability](design/observability.md), [project setup](design/project-setup.md), [scaling](design/scaling.md) added — design docs complete |
| `decisions/` | Architecture Decision Records (ADRs) | [0001](decisions/0001-bundle-based-products-resource-level-capacity.md)–[0022](decisions/0022-expiry-reference-instant-application-clock.md) — catalog & capacity model, single-product requests, no Service entity, inbound-only integration, millicore CPU & stored snapshot, quota contract semantics, single-transaction lifecycle, expiry time rules, persisted rejection outcomes, confirmation ownership & immutability, charging extension, first-come-first-served allocation, concurrency protocol, ORM-only increment-then-verify, API conventions, observability contract, tooling & style, schema conventions, idempotency retention, file & folder naming, serialization boundary, expiry reference instant; [0023](decisions/0023-global-validation-boundary.md) — global validation boundary & lib `pipes/`; [0024](decisions/0024-language-choice-typescript.md) — language choice (TypeScript) — all Accepted |
| `testing/` | Test strategy and critical verification scenarios | [Strategy](testing/strategy.md) added — Vitest, race matrix, disciplines |

## Conventions

- ADRs are numbered `0001-slug.md` with Status / Context / Decision / Alternatives / Consequences, kept concise.
- Material decisions stay **Proposed** until the project owner approves them.
- Terms used anywhere in docs, code, schema, or API come from [`domain/glossary.md`](domain/glossary.md); its _Avoid_ aliases must not be introduced in new material.
- Assumptions are recorded in the document that depends on them and consolidated at finalization.
