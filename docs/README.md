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
8. [`domain/allocation.md`](domain/allocation.md) — confirm rules and allocation ownership; Phase 2 in progress
9. Design and architecture — `design/`
10. Testing strategy — `testing/`
11. Decision records — `decisions/`, created as decisions are approved

## Structure

| Path | Purpose | Status |
|---|---|---|
| `domain/` | Business terminology, entities, rules, lifecycle, invariants | Glossary, entities, resource model, product & contract model, invariants, lifecycle, allocation added — Phase 2 in progress |
| `design/` | Architecture, allocation/concurrency, reliability, observability, notifications, scaling | Planned |
| `decisions/` | Architecture Decision Records (ADRs) | [0001](decisions/0001-bundle-based-products-resource-level-capacity.md) bundle products + resource-level capacity; [0002](decisions/0002-single-product-requests.md) single-product requests; [0003](decisions/0003-services-are-not-modeled.md) services not modeled; [0004](decisions/0004-inbound-only-integration.md) inbound-only integration — all Accepted |
| `testing/` | Test strategy and critical verification scenarios | Planned |

## Conventions

- ADRs are numbered `0001-slug.md` with Status / Context / Decision / Alternatives / Consequences, kept concise.
- Material decisions stay **Proposed** until the project owner approves them.
- Terms used anywhere in docs, code, schema, or API come from [`domain/glossary.md`](domain/glossary.md); its _Avoid_ aliases must not be introduced in new material.
- Assumptions are recorded in the document that depends on them and consolidated at finalization.
