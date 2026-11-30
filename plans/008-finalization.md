# Plan 008 — Finalization

> **Executor rules:** git belongs to the project owner only — never add, stage, or commit. Touch only the files listed here; other agents and the owner may be working in parallel. Run all verification commands before reporting done.

**Goal:** the repository is evaluator-ready: a root README that runs the whole system from a clean checkout, a green CI chain end to end, and no loose ends.

**Scope:** the root `README.md`, plan-state bookkeeping, and the final verification sweep. No behavior changes to application code unless a verification step fails (if it fails, fix the code and say so in the report).

**Dependencies/decisions:** plans 001–007 all DONE. Read first: [project setup](../docs/design/project-setup.md), [observability](../docs/design/observability.md) (the toolbox table), [api](../docs/design/api.md), [ADR 0016](../docs/decisions/0016-observability-contract.md).

**Files (create/modify only these):**
- `README.md` (root — the evaluator's first touch): what the project is (2–3 sentences linking the challenge), **quickstart** (`docker compose up` → migrate + seed + app; then the curl cheatsheet), the **dev API tokens** (`dev-token-alice`, `dev-token-bob`, `dev-token-carol`), the **toolbox table** (health, metrics, logs, `pnpm reconcile`, tests), the repo/doc map (link `docs/README.md`), and the test commands.
- `plans/README.md` — flip every plan's state to DONE.
- `docs/README.md` — final index sync if anything drifted.

**Steps (phased):**

- **Phase 1 — README:** write it per the scope; every command in it must be a command you have actually run in this plan.
- **Phase 2 — the full CI chain locally, in order:** `pnpm lint` → `pnpm typecheck` → `pnpm test:unit` → `pnpm test:int` → `pnpm test:e2e` → coverage report (≥90 gate) → `docker compose build` → image boots. Fix whatever fails; document each fix in the report.
- **Phase 3 — the evaluator walkthrough (the real acceptance):** from scratch — `docker compose down -v`, `docker compose up -d postgres`, `pnpm prisma migrate deploy && pnpm seed`, `pnpm dev`, then run the README curl cheatsheet verbatim: view regions → view capacity (tehran; see the scarce ip pool) → submit as alice (`vm-s` ×2) → 201 reserved with expiry → list → confirm → capacity view shows the shift → cancel a second request → let one expire or cancel it → history shows all outcomes → `curl /docs` → `curl /metrics` → `pnpm reconcile` (zero drift). Everything must work exactly as the README promises.
- **Phase 4 — final sweep:** no `TODO`/`FIXME` in `src/`; no `console.log` (logger only); no secrets or real tokens beyond the documented dev tokens; `.env.example` matches the env module exactly; every document link in `docs/` and `plans/` resolves.

**Acceptance criteria:**
1. The README quickstart works from a clean state, verbatim (phase 3 proves it).
2. The full chain (phase 2) green in one run.
3. Coverage ≥90.
4. All plan states DONE; no broken links; no TODOs in src.

**Verification:** run phases 2–3 in order and attach: the chain outputs, the walkthrough transcript (curl commands + responses), the reconcile output, and the coverage summary.
