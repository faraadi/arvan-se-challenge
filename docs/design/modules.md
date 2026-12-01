# Module Boundaries

The NestJS module map for the modular monolith. Boundaries mirror entity ownership ([entities](../domain/entities.md)); the database is authoritative; all data access — including the increment-then-verify reservations — runs inside the repository of the module that owns the table ([ADR 0014](../decisions/0014-orm-only-increment-then-verify.md)). One deployable whose seams are the documented module interfaces (see [scaling](scaling.md) for where they would split).

## Folder structure

> **Decision — approved structure (project owner, 2026-11-30).**

```
src/
├── configs/            # configuration files — validated and typed at startup
├── i18n/               # message catalogs — English and Persian ([ADR 0015](../decisions/0015-api-contract-conventions.md))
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
    ├── modules/
    │   ├── prisma/     #   PrismaClient
    │   ├── logger/     #   rotating structured logs
    │   ├── metrics/    #   Prometheus registry
    │   └── http/       #   global wiring: interceptor, filters, middleware
    ├── guards/         #   actual guards only (auth.guard.ts)
    ├── filters/        #   http · prisma · base
    ├── interceptors/   #   envelope
    ├── middlewares/    #   request log
    ├── decorators/     #   @RawResponse · @CurrentCustomer
    └── utils/          #   envelope, error codes, app exception, serialize, cursor, request types
```

The root bootstrap (`main.ts`, `AppModule`) wires `configs`, `lib`, and the feature modules. **App-level vs library-level:** everything in `app/` knows the domain and owns tables; everything in `lib/` is reusable with zero domain knowledge — a `lib` module importing from `app/` is a boundary bug. The envelope interceptor, exception filter, and request logging live in `lib/http`; the auth and ownership guards in `lib/guards`; envelope `message` strings come from `i18n` catalogs — **English and Persian**, selected by `Accept-Language` with English fallback — never hard-coded ([ADR 0015](../decisions/0015-api-contract-conventions.md)).

Every feature module follows the internal layout of [ADR 0020](../decisions/0020-file-and-folder-naming-conventions.md):

```
requests/
├── controllers/    requests.controller.ts   (reserved: requests.admin.controller.ts, requests.webhook.controller.ts)
├── providers/      requests.service.ts · requests-history.service.ts · requests.repository.ts
├── guards/         requests-specific guards, when they exist
├── dto/            create-request.dto.ts · paginate-request.dto.ts
└── types/          interfaces and types
```

Casing: files and folders are lowercase kebab with dot-separated roles; classes, interfaces, and types are PascalCase; everything else is camelCase; database tables and columns are snake_case ([ADR 0018](../decisions/0018-schema-conventions.md)).

## Module hierarchy

> **Decision — parent/child modules (project owner, 2026-11-30).** Feature modules compose child sub-modules; each child has its own folder structure (controller, service, repository, DTOs) and module class, registered by its parent — never hard-coded inside the parent's stub. Applied where it earns its keep: `catalog` parents `regions`, `resources`, `products`, and `offerings`. Small modules (`capacity`, `contracts`, `expiry-worker`) stay flat in v1 — the pattern is available to them, not mandatory.

## The three layers

> **Decision — controller / service / repository (project owner, 2026-11-30).** Every request passes through a controller; nothing reaches a service method directly. The duties never mix:

| Layer | Owns | Never does |
|---|---|---|
| **Controller** | routing; payload/params/query validation (class-validator DTOs); access policy/ACL (the caller must own the resource); OpenAPI annotations; mapping results to response DTOs and the envelope ([ADR 0021](../decisions/0021-response-dtos-serialization-boundary.md)) | business rules, SQL |
| **Service** | business rules; transaction orchestration; typed domain errors | HTTP concerns, raw SQL |
| **Repository** | data access for the module's tables, including the increment-then-verify reservations ([ADR 0014](../decisions/0014-orm-only-increment-then-verify.md)) — ORM only | business decisions, HTTP |

Cross-module calls go service → service through public interfaces; a repository is never called from outside its module.

## Module ownership

| Module (children) | Owns (tables) | Public interface — consumed by other modules only through these |
|---|---|---|
| `catalog` (regions, resources, products, offerings) | regions, resources, products, product_resources, product_offerings | listRegions, listProducts(region), productWithBundle(sku), offering checks |
| `capacity` | capacity | reserveBundle(tx, items), commitReservation(tx, items), releaseReservation(tx, items), availability(region) |
| `contracts` | customers, quotas | authenticate(apiKey), reserveContract(tx, customer, product), contract gate evaluation, shiftUsage(tx, …) |
| `requests` | requests, request_resources, request_events | submit, get, list, events, confirm, cancel, expireOne (the guarded transition) |
| `expiry-worker` | — (claims via `requests.expireOne`) | the periodic sweep |

## Transaction wiring

Follows directly from ADRs [0007](../decisions/0007-single-transaction-request-lifecycle.md) and [0013](../decisions/0013-concurrency-protocol.md): **the orchestrator owns the transaction; the table owners own the SQL.** The submit use case lives in the `requests` service. It opens the single transaction and passes it to the owners: `contracts.reserveContract` increments the usage row (taking its lock — the serialization point) and evaluates gates 3–5 by read-back; `capacity.reserveBundle` runs the reservation increments in canonical order — each executing through its own repository inside the shared transaction. `requests` then writes its own rows, snapshot, and event. Every repository executes SQL only on tables its module owns — no module ever touches another's tables — while all statements share the one transaction and the one global lock order. Confirm, Cancel, and Expiry use the same shape with fewer steps: `requests` runs the status guard, then calls `capacity` and `contracts` for the counter shifts.

## Dependency direction

```
app/requests → app/catalog, app/capacity, app/contracts, lib/prisma
app/expiry-worker → app/requests
app/* → lib/* ; lib/* → (never) app/*
```

No cycles by construction: `catalog`, `capacity`, and `contracts` never import `requests`. A circular import is a boundary bug to fix with a redesign, not with a forward declaration (AGENTS.md §8).

## Rules

- All application data access is ORM, inside the owning module's repository; the reservation primitive is increment-then-verify — no raw SQL in code ([ADR 0014](../decisions/0014-orm-only-increment-then-verify.md)).
- Services throw typed domain errors; the `lib/http` exception filter maps them to the envelope with the reason codes from [ADR 0009](../decisions/0009-persisted-rejection-outcomes.md).
- Lazy expiry on read and the sweep both call the same guarded `requests.expireOne` — one transition implementation, two triggers.
- The worker uses `@nestjs/schedule` plus the `worker_lock` lease gate ([ADR 0014](../decisions/0014-orm-only-increment-then-verify.md)) — no process-local flags (AGENTS.md §7.5).

## Hand-offs

- **API (topic 14):** controllers map one-to-one onto these services — the endpoint table there is the controller inventory.
- **Observability (upcoming):** the reconciliation drift queries are exposed by `capacity` and `contracts` — they own the counters being checked.
- **Testing (topic 15):** the three layers are the unit-test seams; the race matrix tests the wiring end to end.
