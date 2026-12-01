# 0023 — One global validation boundary; lib tree gains `pipes/`

**Status:** Proposed (pending project-owner approval)

**Context:** Plan 007 originally gave some controllers param-level `ValidationPipe`s with custom `exceptionFactory` factories so query failures could surface as `INVALID_QUERY` instead of the default `INVALID_BODY`. Nest pipes run in a fixed order — global first, then controller/route/param-level, each pass feeding the next — so the global pipe always threw first and the param-level factories were unreachable dead code. The visible symptom: structurally malformed query values (e.g. `limit=abc`) surfaced as `INVALID_BODY` even though the contract's boundary codes distinguish the request location. Separately, the global route wildcard in `lib/modules/http/http.module.ts` (`forRoutes('*')`) emitted a `LegacyRouteConverter` warning under Nest 12 / Express 5.

**Decision:**

1. **One type-aware global pipe:** `EnvelopeValidationPipe` (`src/lib/pipes/envelope-validation.pipe.ts`) subclasses `ValidationPipe` (`transform` + `whitelist`) and remaps the stock `BadRequestException` by `metadata.type` — `query`/`param` → `INVALID_QUERY`, everything else → `INVALID_BODY` — keeping the original exception as the `cause`. It is registered once in `main.ts` (`configureApp`); no controller declares a validation pipe.
2. **Structural vs value rules split:** the DTOs own payload *shape* (`@IsInt`, `@IsRFC3339`, whitelist); controllers own *value* rules with dedicated codes — `quantity < 1` → `QUANTITY_BELOW_MINIMUM`, TTL `< 1` → `INVALID_BODY`, missing `region` / mixed pagination → `INVALID_QUERY` — because those are domain decisions, not payload shape.
3. **Tree amendment:** `lib/` gains a `pipes/` folder (amends [ADR 0020](0020-file-and-folder-naming-conventions.md) — a new lib role kind, same placement discipline; the pipe is app-agnostic, importing only `lib/utils`).
4. **Middleware wildcard:** `forRoutes('*')` → `forRoutes('{*path}')` (Express 5 / path-to-regexp syntax; silences the legacy-conversion warning, same coverage).
5. **Test scheduling:** vitest `projects` (`unit` / `integration` / `e2e`); only the `e2e` project pins `fileParallelism: false` — its journeys assert exact capacity-counter deltas over the shared database, which parallel workers would race. Unit and integration keep parallel scheduling.
6. **E2e boots the real boundary:** `test/e2e/support/app.ts` calls `configureApp` from `main.ts` (safe via the `require.main === module` guard) instead of re-implementing prefix/pipe — no drift between test and production wiring.

**Alternatives:** param-level pipes (rejected: unreachable — global pipe preempts); one flat global `exceptionFactory` without location awareness (rejected: cannot distinguish body from query); transform-only global pipe plus per-param validation (rejected: same unreachability, more moving parts); keeping `--no-file-parallelism` on the whole `pnpm test` (rejected: slows unit/integration without benefit).

**Consequences:** the boundary-codes mapping lives in exactly one place and is unit-tested directly; `limit=abc` now correctly returns `INVALID_QUERY` at runtime (verified against the built server); the DTO transform guards (`Number(undefined) → undefined`, never `NaN`) still hold under repeated pipe passes and are tested through the real pipe class; e2e cannot drift from production bootstrap. Known trade-off: the `min`-constraint sniffing in the old factory was deleted — the `QUANTITY_BELOW_MINIMUM` guarantee rests on the controllers' explicit checks (unit + e2e asserted).
