# 0017 — Project tooling and style

**Status:** Accepted (project owner, 2026-11-30)

**Context:** Setup and tooling decided with the owner before implementation: runtime, formatting, migration discipline, CI, and editor sharing.

**Decision:**
- **Node.js 24** everywhere (`.nvmrc`, `engines`, CI); **pnpm via corepack** (`packageManager` pinned, lockfile committed); pnpm scripts are the single runner. Prisma client generates on `postinstall`; configuration is one `*.config.ts` file per concern — a `registerAs` namespace reading `process.env` inline with inline defaults, typed via `ConfigType`; the required `DATABASE_URL` fails startup when missing (owner revision, 2026-11-30; supersedes the validate-hook and unknown-key variants).
- **Docker:** multi-stage build; runtime on the official `node:24-alpine` from Docker Hub (owner revision, 2026-11-30 #2 — supersedes the Arvan-mirror default), non-root, production dependencies only. Compose: one env-driven `postgres` service (healthcheck) hosting both the application and test databases (an init script creates the test DB), a one-shot `migrate` job, healthcheck-gated `app`.
- **Migrations run as a separate step, never inside an application instance:** author-time `prisma migrate dev --create-only --name <name>` (SQL reviewed and committed); runtime `prisma migrate deploy` — local and production identical; the idempotent seed runs in the same job after deploy. A migration job completes before instances start — pods never migrate or seed.
- **ESLint owns formatting; no Prettier:** `@stylistic/eslint-plugin` with tabs (width 4), single quotes, `semi: 'never'`; typescript-eslint strict on top of TypeScript `strict` + `noUncheckedIndexedAccess`.
- **Testing:** Vitest (with `@nestjs/testing` and supertest); **coverage gate ≥ 90% lines and branches** over `src/app` and `src/lib` — CI fails below.
- **CI (GitHub Actions):** lint → typecheck (`tsc --noEmit`) → unit → integration/e2e against a `postgres:17` service → Docker image build as a smoke check.
- **Editor sharing:** `.editorconfig` (tabs, width 4, LF); `.vscode/` settings (ESLint fix-on-save, no default formatter) and recommended extensions — identical behavior for every contributor and agent.

**Alternatives:** Prettier (rejected by the owner: one tool owns formatting); Jest (rejected in favor of Vitest); migrations inside the app (rejected: multi-instance pods would race and re-seed).

**Consequences:** [project setup](../design/project-setup.md) keeps the operational detail and links here; a clean checkout yields the same environment for humans and agents.
