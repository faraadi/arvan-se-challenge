# Plan 001 — Scaffold & tooling

> **Executor rules:** git belongs to the project owner only — never add, stage, or commit. Touch only the files listed here; other agents and the owner may be working in parallel. Run all verification commands before reporting done.

**Goal:** a clean checkout runs `pnpm install && pnpm lint && pnpm typecheck && pnpm dev` under the pinned tooling contract.

**Scope:** package/config files, docker + CI, minimal Nest bootstrap with env validation. No feature code, no database access.

**Dependencies/decisions:** [ADR 0017](../docs/decisions/0017-project-tooling-and-style.md), [project setup](../docs/design/project-setup.md), folder structure in [modules](../docs/design/modules.md). Read those first.

**Files (create only these):**
- `package.json` (scripts: dev, build, start, lint, typecheck, test, test:unit, test:int, test:e2e, migrate, seed, reconcile; engines node ≥24; packageManager pnpm pinned), `pnpm-lock.yaml` (generated), `.nvmrc` (`24`), `.gitignore`, `.editorconfig`, `.env.example` (exact table from project-setup.md), `.env` (local copy, gitignored)
- `tsconfig.json` + `tsconfig.build.json` — `strict`, `noUncheckedIndexedAccess`, experimental decorators, emit metadata
- `eslint.config.mjs` — `@stylistic/eslint-plugin` (tabs, width 4, single quotes, `semi: 'never'`), typescript-eslint strict, `eslint-plugin-boundaries` (app modules may not reach into each other's internals; `lib/` may never import from `app/`), `eslint-plugin-import`
- `vitest.config.ts` — v8 coverage, thresholds 90 lines/branches over `src/**`
- `.vscode/settings.json` (ESLint fix-on-save, no default formatter), `.vscode/extensions.json`, husky + lint-staged + commitlint (conventional)
- `Dockerfile` — multi-stage; runtime `FROM docker.arvancloud.ir/node:24-alpine`, non-root
- `docker-compose.yml` — `postgres:17` (healthcheck `pg_isready`), one-shot `migrate` service (command placeholders: `pnpm migrate && pnpm seed`), `app` (depends_on: migrate completed successfully + postgres healthy), a `test` profile with a second database; `.env`-driven
- `.github/workflows/ci.yml` — lint → typecheck → unit → integration/e2e with a `postgres:17` service → docker build smoke
- `src/main.ts`, `src/app/app.module.ts`, `src/configs/env.ts` (validated env module — every variable from `.env.example`, unknown/missing fails startup), `src/types/index.ts` (placeholder)

**Steps (phased — each phase is a clean checkpoint for a sub-agent):**

- **Phase 1 — Package & configs:** init pnpm; install deps (`@nestjs/core`, `@nestjs/common`, `@nestjs/platform-express`, `@nestjs/config`, `reflect-metadata`, `rxjs`; dev: typescript, eslint stack, vitest, husky, commitlint, lint-staged, prisma CLI — the Prisma **schema and client arrive in plan 002**, do not create them here; pin the `@nestjs/*` major explicitly and report the chosen version — docs and skills must reference the same major). Write every config file above.
- **Phase 2 — Lint & test harness:** eslint flat config per ADR 0017 style rules; vitest config with coverage thresholds; one sanity test (`src/types/index.ts` export + a trivial spec) so `pnpm test` is green.
- **Phase 3 — Bootstrap:** Nest factory with graceful shutdown enabled, the validated config module, a single root-level GET `/healthz` stub returning `{ ok: true }` (full health/metrics arrive in plan 003).
- **Phase 4 — Docker & CI:** Dockerfile + compose per files list; CI workflow; verify the compose file parses (`docker compose config -q`).

**Acceptance criteria:**
1. `pnpm install` completes; lockfile committed-ready.
2. `pnpm lint` and `pnpm typecheck` pass.
3. `pnpm test` passes (sanity spec).
4. `pnpm dev` boots and logs the Nest banner; `/healthz` answers 200.
5. `docker compose config -q` parses; CI YAML is valid.

**Verification:** run each acceptance command in order; paste outputs in the completion report.
