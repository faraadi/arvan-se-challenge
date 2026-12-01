# Plan 003 — Shared library & ops endpoints (revision 2)

> **Owner revision (2026-12-01):** restructures `src/lib` into the pinned tree, splits the catch-all exception filter into three focused filters, replaces the hand-rolled i18n with the official `nestjs-i18n` package, merges the ops controllers, and moves the throttler guard out of `providers/`. This text replaces the previous plan in full; the existing implementation is reworked, not preserved. Do not create files outside this plan's inventory — no helper files, no extra abstractions. If logic seems to want a new file, put it in the file it serves.

> **Executor rules:** git belongs to the owner only — never add, stage, or commit. Touch only the files listed here. Never weaken a test, a lint rule, or a config to make something pass. Report real command output.

**Goal:** the same behavioral contract (ADR-0015/0016 — envelope, codes, log schema, en/fa messages, health/metrics/throttling) in the pinned structure below.

**Dependencies/decisions:** [ADR-0020](../docs/decisions/0020-file-and-folder-naming-conventions.md) as revised today (lib tree + module `guards/` folders), [ADR-0015](../docs/decisions/0015-api-contract-conventions.md), [ADR-0016](../docs/decisions/0016-observability-contract.md), [api](../docs/design/api.md), [observability](../docs/design/observability.md). Behavior verified in the 003 review must keep passing.

## Target layout — the pinned tree

```
src/lib/
├── modules/
│   ├── prisma/       prisma.module.ts · prisma.service.ts
│   ├── logger/       logger.module.ts · logger.service.ts
│   ├── metrics/      metrics.module.ts · metrics.service.ts
│   └── http/         http.module.ts — wires the interceptor, the three filters, the middleware
├── guards/           auth.guard.ts — and inline: the CUSTOMER_RESOLVER token + CustomerResolver
│                    interface (the seam by which plan 004's contracts module supplies the
│                    lookup; lib may never import app)
├── filters/          http.filter.ts · prisma.filter.ts · base.filter.ts
├── interceptors/     envelope.interceptor.ts
├── middlewares/      request-log.middleware.ts
├── decorators/       raw-response.decorator.ts · current-customer.decorator.ts
└── utils/            envelope.ts · error-codes.ts · app.exception.ts · serialize.ts ·
                    request.types.ts · cursor.ts

src/i18n/locales/en/error.json + src/i18n/locales/fa/error.json   # content, not lib code
```

Complete file inventory (specs colocated): `modules/prisma/{module,service,service.spec}`, `modules/logger/{module,service,service.spec}`, `modules/metrics/{module,service,service.spec}`, `modules/http/http.module.ts`, `guards/auth.guard.{ts,spec.ts}`, `filters/{http,prisma,base}.filter.{ts,spec.ts}`, `interceptors/envelope.interceptor.{ts,spec.ts}`, `middlewares/request-log.middleware.{ts,spec.ts}`, `decorators/{raw-response,current-customer}.decorator.ts`, `utils/{envelope,error-codes,app.exception,serialize,request.types,cursor}.ts` (+ `serialize.spec.ts`, `cursor.spec.ts`), `src/i18n/locales/{en,fa}/error.json`, `src/app/ops/ops.module.ts`, `src/app/ops/controllers/ops.controller.{ts,spec.ts}`, `src/app/ops/guards/ops-throttler.guard.ts`, `src/app/app.module.ts` (modified).

**Deleted:** everything under `src/lib/i18n/`, the old `src/lib/http/` files, `src/lib/guards/{customer-resolver.ts, current-customer.decorator.ts}`, `src/app/ops/controllers/{health,metrics}.controller.ts(+spec)`, `src/app/ops/providers/ops-throttler.guard.ts`. The logger, metrics, prisma, interceptor, middleware, serialize, cursor, and envelope implementations are **moved, not rewritten** — keep them as they are.

## The three filters

All three share one shape: resolve the language from the request's `Accept-Language` (`fa-*` → `fa`, else `en`), translate the message with `I18nService.t('error.<CODE>', { lang })`, log one line (warn for 4xx; error with stack for 5xx — never headers, tokens, or bodies), respond with the error envelope. No shared abstraction between them beyond `lib/utils` — ~40 lines each.

1. **`http.filter.ts` — `@Catch(AppException, HttpException)`**: an `AppException` maps to its own code/status/data/meta; any other `HttpException` maps through the status table from [api](../docs/design/api.md) (400 `INVALID_BODY`, 401 `UNAUTHORIZED`, 404 `NOT_FOUND`, 409 `TERMINAL_STATE_CONFLICT`, 429 `RATE_LIMITED`; unknown 4xx → `INVALID_BODY`).
2. **`prisma.filter.ts` — `@Catch(PrismaClientKnownRequestError)`**: `P2002` on the `(customerId, idempotencyKey)` unique index → 409 `IDEMPOTENCY_CONFLICT`; every other Prisma error → 500 `INTERNAL_ERROR` with the generic message, details only in the log.
3. **`base.filter.ts` — `@Catch()`**: everything else → 500 `INTERNAL_ERROR`, generic localized message, no exception text to the client, stack logged.

Register all three via `APP_FILTER` in `http.module.ts`; prove with specs that each exception kind lands in the right filter (Nest picks the most specific `@Catch` — assert it, don't assume it).

## i18n — the official package

- Install `nestjs-i18n`; register `I18nModule.forRoot` in `app.module.ts` with `fallbackLanguage: 'en'`, the `Accept-Language` header resolver, and the loader pointed at `src/i18n/locales` — follow the package's current docs for the exact option names.
- `error.json` per locale: **one key per code in `ERROR_CODES`** (21 keys, the full set), Persian translations carried over from the deleted catalogs.
- Delete `src/lib/i18n/` entirely. No custom resolver, parser, or fallback code remains — the package owns all of it.

## ops

- **One controller:** `src/app/ops/controllers/ops.controller.ts` — `healthz`, `readyz` (`SELECT 1` round-trip; 503 envelope when the DB is down), and `metrics` (`@RawResponse()`, Prometheus content type). Delete the two old controllers and their spec; write one spec covering all three routes.
- **The guard moves to `guards/`:** `src/app/ops/guards/ops-throttler.guard.ts` — guards are not providers. The throttler config (buckets, tracker, `skipUnlessDeclared`) stays in `ops.module.ts`.

## Boundaries after the move

The ESLint boundaries element for `lib` must still cover the new depth (`src/lib/modules/prisma/...` matches the `src/lib/(*)` pattern — verify, and widen the pattern if deeper paths escape it). Prove it: a scratch check that a `lib` file importing `@/app/...` fails lint (remove the scratch file afterwards).

## Acceptance criteria

1. `pnpm lint`, `pnpm typecheck`, `pnpm test:unit` green; coverage gate ≥ 90/90.
2. **Structure gates:** `find src/lib -maxdepth 1 -type f` → empty; exactly the seven pinned folders; no `src/lib/i18n`; `lib/guards/` contains only `auth.guard.*`; `src/app/ops/guards/ops-throttler.guard.ts` exists; one ops controller; `src/i18n/locales/{en,fa}/error.json` exist with 21 keys each.
3. **Behavior parity, live:** `/healthz` + `/readyz` envelopes with the DB up; `/readyz` → 503 error envelope with the DB stopped; `/metrics` raw Prometheus text; 404 with `Accept-Language: fa` → the Persian message; a Bearer-token request leaves **0** occurrences of the token in the logs; the `http` log line matches ADR-0016's shape.
4. **Filter specs:** `AppException` → its own code; unknown `Error` → base filter, 500, generic message with **no exception text**; Prisma `P2002`(idempotency) → 409 `IDEMPOTENCY_CONFLICT`; other Prisma errors → 500.
5. `pnpm build` then `node dist/main.js` boots and serves `/healthz`.

**Verification:** run every criterion in order; attach command outputs, the structure-grep results, and the filter-spec output.
