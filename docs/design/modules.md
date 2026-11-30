# Module Boundaries

The NestJS module map for the modular monolith. Boundaries mirror entity ownership ([entities](../domain/entities.md)); the database is authoritative; guarded SQL runs inside the repository of the module that owns the table ([ADR 0013](../decisions/0013-concurrency-protocol.md)). One deployable whose seams are the documented module interfaces (see [scaling](scaling.md) for where they would split).

## Folder structure

> **Decision — approved structure (project owner, 2026-11-30).**

```
src/
├── configs/            # configuration files — validated and typed at startup
├── i18n/               # message catalogs for human-facing texts (the API envelope's `message`)
├── types/              # shared TypeScript types and interfaces
├── app/                # feature modules — the application and its tables
│   ├── catalog/        #   parent module
│   │   ├── regions/   #     child module: own folder, controller, service, repository, DTOs
│   │   ├── resources/
│   │   ├── products/
│   │   └── offerings/
│   ├── capacity/
│   ├── contracts/
│   ├── requests/
│   └── expiry-worker/
└── lib/                # shared library — app-agnostic, never imports from app/
    ├── prisma/         #   PrismaClient, transaction helper
    ├── logger/         #   structured logging setup
    ├── dto/            #   base DTO classes and envelope definitions
    ├── http/           #   envelope interceptor, exception filter, request logging
    ├── guards/         #   auth guard, ownership guard, custom decorators
    └── utils/
```

The root bootstrap (`main.ts`, `AppModule`) wires `configs`, `lib`, and the feature modules. **App-level vs library-level:** everything in `app/` knows the domain and owns tables; everything in `lib/` is reusable with zero domain knowledge — a `lib` module importing from `app/` is a boundary bug. The envelope interceptor, exception filter, and request logging live in `lib/http`; the auth and ownership guards in `lib/guards`; envelope `message` strings come from `i18n` catalogs, never hard-coded.

## Module hierarchy

> **Decision — parent/child modules (project owner, 2026-11-30).** Feature modules compose child sub-modules; each child has its own folder structure (controller, service, repository, DTOs) and module class, registered by its parent — never hard-coded inside the parent's stub. Applied where it earns its keep: `catalog` parents `regions`, `resources`, `products`, and `offerings`. Small modules (`capacity`, `contracts`, `expiry-worker`) stay flat in v1 — the pattern is available to them, not mandatory.

## The three layers

> **Decision — controller / service / repository (project owner, 2026-11-30).** Every request passes through a controller; nothing reaches a service method directly. The duties never mix:

| Layer | Owns | Never does |
|---|---|---|
| **Controller** | routing; payload/params/query validation (class-validator DTOs); access policy/ACL (the caller must own the resource); OpenAPI annotations; mapping results to the envelope | business rules, SQL |
| **Service** | business rules; transaction orchestration; typed domain errors | HTTP concerns, raw SQL |
| **Repository** | data access for the module's tables, including the guarded raw SQL ([ADR 0013](../decisions/0013-concurrency-protocol.md)) | business decisions, HTTP |

Cross-module calls go service → service through public interfaces; a repository is never called from outside its module.

## Module ownership

| Module (children) | Owns (tables) | Public interface — consumed by other modules only through these |
|---|---|---|
| `catalog` (regions, resources, products, offerings) | regions, resources, products, product_resources, product_offerings | listRegions, listProducts(region), productWithBundle(sku), offering checks |
| `capacity` | capacity | reserveBundle(tx, items), commitReservation(tx, items), releaseReservation(tx, items), availability(region) |
| `contracts` | customers, quotas | authenticate(apiKey), lockContract(tx, customer, product), contract gate evaluation, shiftUsage(tx, …) |
| `requests` | requests, request_resources, request_events | submit, get, list, events, confirm, cancel, expireOne (the guarded transition) |
| `expiry-worker` | — (claims via `requests.expireOne`) | the periodic sweep |

## Transaction wiring

Follows directly from ADRs [0007](../decisions/0007-single-transaction-request-lifecycle.md) and [0013](../decisions/0013-concurrency-protocol.md): **the orchestrator owns the transaction; the table owners own the SQL.** The submit use case lives in the `requests` service. It opens the single transaction and passes it to the owners: `contracts.lockContract` runs `SELECT … FOR UPDATE` and evaluates gates 3–5; `capacity.reserveBundle` runs the guarded UPDATEs in canonical order — each executing through its own repository inside the shared transaction. `requests` then writes its own rows, snapshot, and event. Every repository executes SQL only on tables its module owns — no module ever touches another's tables — while all statements share the one transaction and the one global lock order. Confirm, Cancel, and Expiry use the same shape with fewer steps: `requests` runs the status guard, then calls `capacity` and `contracts` for the counter shifts.

## Dependency direction

```
app/requests → app/catalog, app/capacity, app/contracts, lib/prisma
app/expiry-worker → app/requests
app/* → lib/* ; lib/* → (never) app/*
```

No cycles by construction: `catalog`, `capacity`, and `contracts` never import `requests`. A circular import is a boundary bug to fix with a redesign, not with a forward declaration (AGENTS.md §8).

## Rules

- Guarded statements are parameterized raw SQL inside the owning module's repository ([ADR 0013](../decisions/0013-concurrency-protocol.md)); the ORM handles everything else.
- Services throw typed domain errors; the `lib/http` exception filter maps them to the envelope with the reason codes from [ADR 0009](../decisions/0009-persisted-rejection-outcomes.md).
- Lazy expiry on read and the sweep both call the same guarded `requests.expireOne` — one transition implementation, two triggers.
- The worker uses `@nestjs/schedule` plus the advisory-lock gate ([ADR 0013](../decisions/0013-concurrency-protocol.md)) — no process-local flags (AGENTS.md §7.5).

## Hand-offs

- **API (topic 14):** controllers map one-to-one onto these services — the endpoint table there is the controller inventory.
- **Observability (upcoming):** the reconciliation drift queries are exposed by `capacity` and `contracts` — they own the counters being checked.
- **Testing (topic 15):** the three layers are the unit-test seams; the race matrix tests the wiring end to end.
