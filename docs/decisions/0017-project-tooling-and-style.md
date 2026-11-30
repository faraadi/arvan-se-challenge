# 0017 — Project tooling and style

**Status:** Accepted (project owner, 2026-11-30)

**Context:** Setup and tooling decided with the owner before implementation: runtime, formatting, migration discipline, CI, and editor sharing.

**Decision:**
- **Node.js 24** everywhere (`.nvmrc`, `engines`, CI); **pnpm via corepack** (`packageManager` pinned, lockfile committed); pnpm scripts are the single runner. Prisma client generates on `postinstall`; startup validates environment variables and fails on unknown or missing ones.
- **Docker:** multi-stage build; runtime on `node:24-alpine` pulled through the Arvan mirror (`docker.arvancloud.ir/node:24-alpine`), non-root, production dependencies only. Compose: `postgres` (healthcheck), a one-shot `migrate` job, healthcheck-gated `app`; a `test` profile with its own database.
- **Migrations run as a separate step, never inside an application instance:** author-time `prisma migrate dev --create-only --name <name>` (SQL reviewed and committed); runtime `prisma migrate deploy` — local and production identical; the idempotent seed runs in the same job after deploy. A migration job completes before instances start — pods never migrate or seed.
- **ESLint owns formatting; no Prettier:** `@stylistic/eslint-plugin` with tabs (width 4), single quotes, `semi: 'never'`; typescript-eslint strict on top of TypeScript `strict` + `noUncheckedIndexedAccess`.
- **`eslint-plugin-boundaries`** mechanically enforces the module rules from [modules](../design/modules.md). husky + lint-staged at commit; commitlint enforces conventional commits.
- **Testing:** Vitest (with `@nestjs/testing` and supertest); **coverage gate ≥ 90% lines and branches** over `src/app` and `src/lib` — CI fails below.
- **CI (GitHub Actions):** lint → typecheck (`tsc --noEmit`) → unit → integration/e2e against a `postgres:17` service → Docker image build as a smoke check.
- **Editor sharing:** `.editorconfig` (tabs, width 4, LF); `.vscode/` settings (ESLint fix-on-save, no default formatter) and recommended extensions — identical behavior for every contributor and agent.

**Alternatives:** Prettier (rejected by the owner: one tool owns formatting); Jest (rejected in favor of Vitest); migrations inside the app (rejected: multi-instance pods would race and re-seed).

**Consequences:** [project setup](../design/project-setup.md) keeps the operational detail and links here; a clean checkout yields the same environment for humans and agents.
