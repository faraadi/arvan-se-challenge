# AGENTS.md

## 1. Project Context

This repository contains the backend implementation for the **Arvan Cloud Capacity Allocation Challenge**.

The goal is to design and implement the backend core of a cloud resource-capacity management system. The system helps customers:

1. View product capacity/availability.
2. Submit requests for the capacity they need.
3. Track the status of their requests.
4. Complete or cancel an allocation process.
5. View their previous requests.

The system models a cloud provider offering products across geographical regions. Products may consume multiple resource types, such as CPU, memory, storage, GPU, IP addresses, or managed-service capacity.

This is a constrained engineering challenge, not an attempt to recreate Arvan Cloud's production infrastructure.

## 2. Confirmed Project Decisions

The following decisions have been explicitly selected:

- **Language:** TypeScript
- **Backend framework:** NestJS
- **Database:** PostgreSQL
- **Development approach:** AI-assisted, with the human engineer retaining architectural ownership and reviewing important changes.
- **Evaluation focus:** Architecture, implementation quality, reliability, and distributed-systems concerns.

Do not silently replace these choices.

Other implementation details (ORM, validation library, test runner, background-job mechanism, module boundaries, entity model, request states, reservation TTL, and allocation strategy) must be checked against the repository and the current design decisions. Treat them as undecided unless documented otherwise.

## 3. Source of Truth and Priority

When instructions or assumptions conflict, use this priority order:

1. The official challenge document and its explicit requirements.
2. Decisions explicitly confirmed by the project owner.
3. Accepted architecture/design decision records in `docs/decisions/`.
4. This file.
5. Existing implementation and conventions in the repository.
6. Agent proposals and general preferences.

Do not turn an assumption or an earlier brainstorming suggestion into a confirmed requirement.

If a requirement is ambiguous:
- Identify the ambiguity.
- Explain the practical alternatives and trade-offs.
- Recommend a reasonable default.
- Record the assumption in the appropriate design document.
- Ask the project owner when the choice materially affects domain behavior, data integrity, API contracts, or scope.

## 4. Challenge Requirements

### 4.1 Domain and business characteristics

The design must account for the following facts from the challenge:

- Products are offered in geographical regions.
- Products consume one or more resource types.
- Resource types do not necessarily share the same allocation policy:
  - Some resources are divisible.
  - Some resources are offered as discrete/indivisible units.
  - Product-specific sales limits may differ.
- Customers have contractual limits on product usage.
- A single service request may require multiple resource types.
- Initial acceptance of a request does not mean that service creation is complete.
- A customer may complete the process, cancel it, or abandon it without a known outcome.
- Some products have abundant capacity; others may have scarce or limited capacity.
- The system is used by customer-facing interfaces, customer automation tools, and internal company services.
- Capacity information can become stale between viewing availability and submitting a request.
- Clients may retry a request when its outcome is unknown.
- Some workflows may start but never finish.
- Parts of the infrastructure may temporarily become unavailable and later recover.
- Behavior after recovery must be explainable and inspectable.

### 4.2 Required customer capabilities

The backend must support:

- Viewing product capacity/availability.
- Submitting a capacity request.
- Tracking request status.
- Completing or cancelling the allocation process.
- Listing previous requests belonging to a customer.

### 4.3 Explicitly out of scope

Do not implement these unless the project owner explicitly changes the scope:

- A graphical user interface.
- Full authentication and user-management functionality.
- Real payment processing or billing.
- Actual provisioning of virtual machines or cloud infrastructure.
- Real multi-region infrastructure deployment.

The domain and architecture may model multiple regions and explain how the design could evolve, but the submission does not need to deploy real infrastructure in multiple regions.

## 5. Engineering Priorities

Prioritize work in this order:

1. **Correctness and data integrity**
2. **Concurrency safety**
3. **Clear domain behavior and lifecycle transitions**
4. **Failure handling and recovery**
5. **Testability**
6. **Operational clarity and observability**
7. **Maintainability and simplicity**
8. **Performance where it matters**

Do not optimize hypothetical scale at the expense of correctness or delivery time.

## 6. Non-Negotiable Invariants to Design and Test

The exact implementation must be decided during design, but the system must preserve these invariants:

- Capacity must never be over-allocated.
- A request requiring multiple resources must not leave a partial reservation when the operation fails.
- Customer contractual limits must be enforced under concurrent requests.
- Product-specific limits, if included in the accepted model, must also be concurrency-safe.
- A retry must not accidentally create a second logical request or reserve capacity twice.
- A reservation must not be completed after it has expired.
- A reservation must be released at most once.
- Terminal request states must not be changed by an invalid or repeated transition.
- A worker restart or retry must not corrupt counters or duplicate side effects.
- Database state must remain explainable and reconcilable after failures.
- Availability reads are advisory; the authoritative capacity check must happen as part of the allocation transaction.

Use database constraints and transaction semantics as part of the correctness strategy. Do not rely only on application-level checks.

## 7. Architecture Guidelines

### 7.1 Start simple

Prefer a **modular monolith** unless a documented requirement demonstrates that another architecture is necessary.

Keep domain behavior, application orchestration, infrastructure concerns, and HTTP presentation clearly separated. Do not introduce layers or abstractions that add indirection without protecting a real boundary.

### 7.2 Database is authoritative

PostgreSQL is the source of truth for capacity, reservations, allocations, quotas, and request lifecycle state.

Any cache or external queue introduced later must not become an independent authority for allocation correctness.

### 7.3 Concurrency must be explicit

For every operation that changes capacity or quota:

- Identify the rows and invariants being protected.
- Define transaction boundaries.
- Define lock acquisition order.
- Consider deadlocks and bounded retry behavior.
- Consider duplicate requests and repeated transitions.
- Add tests that exercise genuinely concurrent operations.

Do not assume that a read-check-write sequence is safe merely because it runs inside an application service.

### 7.4 Multi-resource operations

A request may require several resource types. Design the allocation operation so that all required constraints are checked and all related reservations are committed atomically, or none are.

Avoid a design that can leave CPU reserved while memory or IP allocation fails.

### 7.5 Background work and recovery

Any expiration or recovery mechanism must be safe with multiple application instances and after process restarts.

Prefer durable database-backed work/state where it is sufficient. Do not add Redis, BullMQ, Kafka, RabbitMQ, or another infrastructure dependency without a concrete requirement and a documented trade-off.

Scheduled jobs must be safe to run more than once. Use database coordination/locking where needed; do not rely on an in-memory singleton or a process-local flag for distributed coordination.

## 8. TypeScript and NestJS Guidelines

- Use strict TypeScript settings where practical.
- Prefer explicit, readable types over `any`.
- Keep controllers thin; business rules do not belong in controllers.
- Keep database-specific behavior in infrastructure/repository code.
- Keep application use cases explicit and testable.
- Avoid circular module dependencies. Revisit module boundaries rather than masking architectural cycles.
- Do not expose ORM models directly as public API contracts.
- Validate external input at the application boundary.
- Use explicit domain errors and map them to appropriate HTTP responses.
- Keep configuration centralized and validate required environment variables at startup.
- Do not hardcode secrets, credentials, or environment-specific values.
- Follow the versions, package manager, scripts, and conventions already established by the repository. Do not upgrade major dependencies without a clear reason and approval.

### Code organization conventions (owner-confirmed 2026-12-01)

- Module-level constants live in the module's single `*.constant.ts` file, grouped — never inline in services/controllers, and never one file per constant.
- All configuration access goes through the injected `ConfigService`, read per key as `get/getOrThrow<T>('scope.key')`; required keys use `getOrThrow`, optional keys keep an explicit fallback. Application code never imports from `@/configs/**` — the only import site is the registration in `app.module.ts` (type imports included in the ban).
- Comments are at most two lines: intent and invariants only. A comment that restates the code is deleted, not rewritten; ADR pointers are one line.
- Service, controller, and repository files open with imports and then the class. Single-use helpers are private methods; shared helpers live in the module's one `utils/` file or `@/lib/utils`; dead helpers are deleted.
- Interfaces and types live in the module's `types/*.types.ts` (or `src/types/`), never embedded in behavior files.
- Logging goes through the injected `LoggerService` (`src/lib/modules/logger`), injected as `private readonly logger: LoggerService`. Logger contexts are `ClassName.name` — `main.ts`'s `'Bootstrap'` is the one non-class exception. `@nestjs/common`'s `Logger` class is never used directly.
- No `!` definite-assignment property assertions — declare properties properly and assign them in the constructor or at use site.

## 9. Database Guidelines

- Use PostgreSQL-specific capabilities deliberately and document important choices.
- Use appropriate unique, foreign-key, check, and index constraints.
- Use integer-based units for resource quantities where fractional arithmetic would be unsafe; define units and conversion rules explicitly.
- Avoid floating-point arithmetic for capacity accounting.
- Make transaction boundaries visible in code.
- Use raw SQL only where it provides a necessary capability or clearer control (for example, row locking); keep it parameterized and reviewable.
- Be careful with ORM transaction APIs: all operations that must be atomic must use the same transaction context.
- Define deletion behavior explicitly for records involved in audit history or allocation history.
- Treat denormalized counters as derived/maintained state that needs invariants and reconciliation tests.

Do not finalize the schema before the domain rules and allocation invariants are documented.

## 10. API Guidelines

- Keep API contracts explicit and consistent.
- Use appropriate HTTP methods and status codes.
- Validate path parameters, query parameters, headers, and request bodies.
- Make retry-sensitive operations idempotent where required.
- Do not trust a customer identifier supplied by a caller as proof of identity. Authentication is out of scope, but document that production identity must come from a trusted authentication context.
- Document error responses, especially capacity exhaustion, quota exhaustion, invalid transitions, expired reservations, and idempotency conflicts.
- Provide OpenAPI documentation for the implemented API.
- `/docs` serves the `@scalar/nestjs-api-reference` UI; the raw OpenAPI document stays at `/docs-json`.

## 11. Testing Requirements

Tests are part of the implementation, not a final optional activity.

At minimum, cover:

### Domain and application behavior
- Valid and invalid request creation.
- Resource requirement calculation.
- Customer quota enforcement.
- Product limits, if part of the accepted design.
- Valid and invalid lifecycle transitions.
- Completion, cancellation, and expiration.
- Repeated operations and idempotency behavior.

### Concurrency and integrity
- Two or more requests competing for the last available capacity.
- Concurrent requests competing for the same customer quota.
- Concurrent requests requiring overlapping sets of resources.
- Multiple workers attempting to expire the same reservation.
- Repeated completion, cancellation, and expiration attempts.
- Rollback when one of several required resources is unavailable.

### Recovery
- Worker/process restart while reservations are pending.
- Expiration processing after downtime.
- Retried jobs or repeated scheduled execution.
- Reconciliation of maintained counters against source records.

Prefer integration tests against a real PostgreSQL instance for transaction, locking, constraint, and concurrency behavior. Mock-only tests cannot prove database concurrency correctness.

Tests must be deterministic and should not depend on arbitrary sleeps when synchronization primitives or explicit database state can be used.

## 12. Documentation, Plans, and Architecture Decision Records

Keep project knowledge in the following structure. Create only the documents that provide real value; do not create one file for every small topic.

```text
docs/
  README.md                 # Documentation index and reading order
  domain/                   # Business terminology, rules, entities, lifecycle
  design/                   # Architecture, allocation/concurrency, reliability
  decisions/                # Accepted Architecture Decision Records (ADRs)
  testing/                  # Test strategy and important verification scenarios
plans/
  README.md                 # Active plan index and plan-writing rules
  *.md                      # Small, task-specific implementation plans
```

### Documentation responsibilities

- `docs/domain/`: describe business terminology, domain concepts, invariants, policies, and lifecycle rules. This is the reference for intended domain behavior.
- `docs/design/`: describe technical solutions and their boundaries, such as module architecture, database/concurrency strategy, API design, and failure recovery.
- `docs/decisions/`: store accepted ADRs for material architectural or domain decisions.
- `docs/testing/`: describe the verification strategy and critical test scenarios.
- `plans/`: contain short-lived, actionable plans for specific implementation tasks. Plans are not a substitute for domain/design documentation or ADRs.
- `docs/README.md` and `plans/README.md` must explain the contents and link to relevant documents. Keep these indexes current when adding or moving documents.

### Architecture Decision Records (ADRs)

Create an ADR in `docs/decisions/` whenever a material decision affects architecture, domain behavior, data integrity, concurrency, reliability, API compatibility, or operational complexity. Use sequential, descriptive filenames, for example `0001-atomic-multi-resource-allocation.md`.

Each ADR should be concise and include:

1. **Status:** Proposed, Accepted, Rejected, or Superseded.
2. **Context:** The problem and constraints.
3. **Decision:** The chosen approach, stated clearly.
4. **Alternatives:** The realistic options considered and why they were not selected.
5. **Consequences:** Benefits, trade-offs, limitations, and follow-up implications.

An agent may draft an ADR, but must not mark a material decision as Accepted without the project owner's approval. When a decision changes, create or update the relevant ADR and clearly supersede the previous decision; do not silently rewrite history. Link ADRs from the relevant domain/design documents and implementation plans.

Do not create ADRs for trivial implementation details. Do not claim guarantees that the implementation and tests do not establish.

## 13. AI Agent Workflow

AI agents are implementation assistants. The project owner retains responsibility for architecture, scope, domain behavior, and final acceptance.

### Domain decisions require explicit approval

**No agent may silently change, reinterpret, or introduce a domain decision.** This includes (but is not limited to) resource semantics, quota/limit rules, allocation policy, request states and transitions, reservation/expiration behavior, cancellation semantics, and what happens after failures.

Before implementing a task that requires a new or changed domain rule:

1. Identify the existing rule and the exact ambiguity or conflict.
2. Explain the practical alternatives and their consequences briefly.
3. Recommend one option.
4. Ask the project owner for an explicit decision before proceeding with the affected behavior.
5. After approval, update the relevant `docs/domain/` document and create/update an ADR in `docs/decisions/` when the choice is material.

An agent may continue with independent work that does not depend on the unresolved decision, but must not make the decision implicitly through code, schema, tests, or API behavior. Tests must reflect approved domain rules, not be used to legitimize an unapproved assumption.

### Plans must be short, executable, and verifiable

Before a multi-step implementation task, create or update one focused plan under `plans/` and link it from `plans/README.md`. Keep the plan proportional to the task: avoid lengthy speculative design, repeated background, and generic checklists.

Every plan must state:

- **Goal:** one clear outcome.
- **Scope:** what is and is not included.
- **Dependencies/decisions:** relevant docs and any approvals required before implementation.
- **Steps:** small, ordered actions that an agent can execute; each step should identify the expected code/doc/test outcome.
- **Acceptance criteria:** observable conditions that determine whether the task is done.
- **Verification:** exact relevant tests, checks, or commands to run.

A plan is valid only if its steps are actionable and its acceptance criteria can be checked. Prefer a small number of concrete steps over exhaustive task decomposition. Do not turn every implementation detail into a separate step. Avoid duplicating domain/design explanations: link to `docs/domain/`, `docs/design/`, and accepted ADRs instead.

Keep plans current while working. Mark completed steps only after verifying them, record blockers or changed assumptions, and remove/archive obsolete plans according to the repository's conventions. If implementation reveals a material design/domain decision, stop the affected work and follow the approval process above rather than expanding the plan around an unapproved assumption.

### Before changing code

1. Inspect the repository, package scripts, dependencies, and existing conventions.
2. Read this file, `docs/README.md`, `plans/README.md`, and the relevant domain/design documents and ADRs.
3. Identify the exact task and its acceptance criteria; create or update a concise plan under `plans/` when the task needs multiple steps.
4. Check whether the task depends on an undecided or previously approved domain/architecture choice.
5. If a material decision is unresolved or must change, present concise options and a recommendation and wait for the project owner's approval before implementing the affected behavior.

### While implementing

- Work in small, reviewable increments.
- Prefer complete vertical slices over broad, unfinished scaffolding.
- Do not make unrelated refactors.
- Do not add dependencies without explaining why they are needed.
- Do not silently change public API contracts or database semantics.
- Add or update tests with each behavior change.
- Preserve existing working behavior unless the task explicitly changes it.
- Keep comments focused on intent, invariants, and non-obvious trade-offs; do not narrate obvious code.

### Before declaring a task complete

1. Run relevant tests.
2. Run type-checking and linting scripts that exist in the repository.
3. Run formatting checks if the repository defines them.
4. Review the diff for unrelated changes, unsafe shortcuts, missing error handling, and accidental secrets.
5. Report commands executed and their outcomes.
6. State known limitations and any follow-up work.

Never claim that tests, builds, migrations, or commands passed unless they were actually executed and their results observed.

### When uncertain

Do not guess about business semantics, silently invent requirements, or make irreversible design choices. State the uncertainty and ask the project owner when it materially affects correctness or scope.

## 14. Delivery Standard

The finished project should be:

- Easy for an evaluator to run from a clean checkout.
- Reproducible through documented commands and container configuration.
- Covered by meaningful unit and PostgreSQL integration tests.
- Explicit about assumptions and limitations.
- Designed so capacity decisions remain correct under concurrency.
- Understandable through code, tests, and architecture documentation.

A smaller, correct, well-tested implementation is preferable to a larger implementation with unproven guarantees.
