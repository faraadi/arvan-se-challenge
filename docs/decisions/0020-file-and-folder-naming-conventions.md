# 0020 — File and folder naming conventions

**Status:** Accepted (project owner, 2026-11-30)

**Context:** Executing agents must not invent names. The owner pinned the module layout and the casing rules before implementation begins.

**Decision:**

**Feature-module layout** — every module under `src/app/<module>/`:

```
module/
├── controllers/
│   ├── module.controller.ts           // public, user-facing endpoints
│   ├── module.admin.controller.ts     // admin and operations endpoints (reserved name)
│   └── module.webhook.controller.ts    // outward-facing endpoints (reserved name)
├── providers/
│   ├── module.service.ts               // the module's common business logic
│   ├── module-<topic>.service.ts       // extracted logic, keeping the common service clean
│   ├── module.strategy.ts              // other provider kinds, named by role
│   └── module.repository.ts            // data access
├── dto/
│   └── create-module.dto.ts · update-module.dto.ts · paginate-module.dto.ts
└── types/
    └── interfaces and types
```

A module creates **only the files it needs**. The admin and webhook controllers are reserved names — v1 has neither (no admin API; integration is inbound-only per [ADR 0004](0004-inbound-only-integration.md)) — created only when such endpoints appear. The ops endpoints (health, metrics) live in one small `src/app/ops/` module, not per-module admin controllers.

**`lib/` follows its own pinned tree** (owner revision, 2026-12-01 — supersedes the earlier flat-lib decision): `modules/` (prisma, logger, metrics, http — each a folder with its module + service files), `guards/` (actual guards only), `filters/`, `interceptors/`, `middlewares/`, `decorators/`, `utils/`. A module that belongs in lib lives under `lib/modules/<name>/`; nothing may be created outside the tree. Feature modules gain a **`guards/` folder** — guards are not providers (e.g. `src/app/ops/guards/ops-throttler.guard.ts`).

**Casing:**

- **Files and folders:** lowercase; multi-word names in kebab-case; roles dot-separated — `requests.controller.ts`, `requests-history.service.ts`, `create-request.dto.ts`. Folders inside a module: `controllers/`, `providers/`, `dto/`, `types/`.
- **camelCase** for almost everything else — variables, functions, class members, ORM fields, and the response envelope fields (`data`, `meta`, `ok`, `message`, `error`).
- **PascalCase** for class names, interfaces, and types — `RequestsService`, `SubmitResult`, `Envelope<T>`.
- **snake_case** for database tables and columns ([ADR 0018](0018-schema-conventions.md)).

**Alternatives:** flat feature modules (rejected: the owner wants the controller/provider/dto/types separation); executor-discovered naming (rejected by definition).

**Consequences:** Plans 003–007 list their files in exactly this shape; the reviewing agent checks layout compliance at every verification pass. See [modules](../design/modules.md).
