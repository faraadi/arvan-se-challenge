# Plan 009 — Pre-submission fixes

> **Executor rules (unchanged):** git belongs to the owner only — never `git add`, stage, commit, or revert. The working tree already contains the owner's uncommitted in-progress files: **do not be alarmed by them, do not touch them beyond the files listed here, do not revert anything** — simply edit on top of the current state. Never weaken a test, a lint rule, or a config to make something pass. Report real command output.

**Goal:** close the findings from the final external review (reviewer report, 2026-12-02) — the sweep's failure modes, the stale-confirm seam, the governance and comment-quality regressions, the dead metrics surface, and the small hygiene items.

**Scope:** only the files named below. No feature work, no refactors beyond the listed items.

**Dependencies/decisions:** owner rulings 2026-12-02 — S2 strict fix confirmed; ADR-0023 **Accepted**; the full small-fix batch confirmed. Read first: `docs/domain/lifecycle.md` (Expiry rules), `docs/domain/invariants.md` (6, 8, 12), `docs/decisions/0014-orm-only-increment-then-verify.md`, `docs/decisions/0016-observability-contract.md`, `docs/decisions/0022-expiry-reference-instant-application-clock.md`.

---

## Phase 1 — The expiry worker's failure modes (C1, C2)

**C1 — poison row must not block the queue.** In `src/app/expiry-worker/providers/expiry-worker.service.ts`, `drainExpired` currently returns on the first failed candidate. Change to **skip-and-continue**: catch a per-row failure, log one `warn` line (context `ExpiryWorkerService`, the request id and the error message — never a stack for expected domain failures like `NO_QUOTA_ROW`), increment a new `sweep_poison_total` counter on the metrics service, and continue to the next candidate. A poison row re-fails alone every cycle; the rest of the queue drains.

- Add the counter to `src/lib/modules/metrics/metrics.service.ts` (name: `sweep_poison_total`, help: expired-candidate releases that failed and were skipped).
- **Test** in `test/integration/worker.spec.ts`: create two stale `RESERVED` requests; **delete the quota row** of the first (the realistic poison — an operator removal; requests deliberately have no FK to quotas); run one cycle → the second request expires normally with counters returned; the first remains `RESERVED`, one poison log line and one counter increment recorded; `pnpm reconcile` still zero drift.

**C2 — the sweep must not die without its seed row.** In the lease acquisition: before the CAS, `upsert` the row — `where: { name: 'sweep' }`, `create: { name: 'sweep', lockedUntil: new Date(0) }`, `update: {}` (create-if-missing only; never steals a live lease). Remove the misleading "another instance holds the lease" log for the absent-row case — with the upsert, count 0 now genuinely means "held".
- **Test:** delete the `worker_lock` row, run a cycle → the row is recreated and the sweep proceeds.

## Phase 2 — The stale-confirm seam, strictly (S2) + transition retries (C3)

**S2 — a deadline-passed reservation is deterministically expired before any customer action.** In `src/app/requests/providers/requests.service.ts`: `confirm` and `cancel` run the same lazy-expiry guard first (best-effort, the existing `expireOne` with the ADR-0022 application-clock reference), then the guarded transition. A post-deadline confirm/cancel therefore lands on an `EXPIRED` request → `409 TERMINAL_STATE_CONFLICT` with the current status in `data`, and the capacity and quota were already released by the expiry. Update `docs/domain/lifecycle.md`'s expiry bullet: lazy check runs **on read and before customer actions** — one clause, matching what the code now does.

- **Killing test** in `test/integration/transitions.spec.ts`: insert a request with `expiry` in the past and status `RESERVED` (direct create — the sweep is not running in this suite); `confirm` → `409`, status read back as `EXPIRED`, capacity counters returned; then the same for `cancel`. A regression that removes the expiry check must fail this test.

**C3 — retries on transitions.** Wrap `confirm`, `cancel`, and `expireOne` in the existing `withRetry` helper (submit already uses it). The helper must keep excluding domain outcomes — only the retryable codes listed in the constants file — so terminal conflicts stay single-shot and deterministic.

## Phase 3 — Constants, retry codes, DTO bound, dead metrics (C4, C5, T3)

- **C4:** add the Prisma interactive-transaction timeout error to `RETRYABLE_CODES` in `src/app/requests/requests.constant.ts` alongside `40P01`/`40001`/connection loss.
- **C5:** in `src/app/requests/dto/create-request.dto.ts`, add a `@Max(Number.MAX_SAFE_INTEGER)` bound to `quantity` — inbound BigInt precision beyond the safe range is now a boundary rejection instead of silent loss.
- **T3 — the dead metrics surface.** Wire the two that have production meaning, delete the two that do not:
  - Call `metrics.recordTransition('<type>')` at every event-write site in `requests.service.ts` (`reserved`, `rejected`, `confirmed`, `cancelled`, `expired`) and `recordIdempotentReplay()` in the replay path.
  - **Delete** `setDrift` and `setDbPoolConnections` (with their spec references) from the metrics service: drift is the reconcile CLI's job, pool monitoring is Postgres tooling's job — a metric with no production writer is dead code.
  - Append a dated note (2026-12-02) to ADR-0016's Decision: "Owner revision: transitions and replay counters are wired at their production call sites; the drift gauge and DB-pool series are removed — drift is served by the reconcile CLI, pool state by database tooling."

## Phase 4 — Comment repair (T2)

A mechanical two-line-enforcement pass clipped ~53 comments mid-sentence across ~20 files — e.g. `requests.service.ts:56` ("…or replay the */"), `requests.controller.ts:57` ("Thin by / never a 403"), `requests.repository.ts:134` ("The only data-access point for `requests`, `request_resources`, and */"). Sweep the files the clipper touched (`grep -rn '\*/$' src/` and inspect each flagged block): rewrite each broken comment to say its full thing **within two lines** — compress properly, never truncate. Comments keep their current intent and ADR pointers. No logic changes in this phase.

## Phase 5 — Governance and hygiene (T1, S4, T5, papercuts)

- **T1:** flip `docs/decisions/0023-global-validation-boundary.md` status to `**Accepted (project owner, 2026-12-02)**` and update its `docs/README.md` index entry (drop the "Proposed" marker).
- **S4:** write `docs/decisions/0024-language-choice-typescript.md` — a short ADR: context (the challenge lists Go as a plus), decision (TypeScript + NestJS, owner-confirmed at project start, fluency and review speed over the hint), consequences (the correctness core — guarded transitions, lease, FCFS — is language-agnostic and dated here so a rewrite is a translation, not a redesign). Add it to the `docs/README.md` index.
- **T5:** the `Accept-Language` parsing is duplicated ×3 across the filters while the registered i18n resolver sits unused. Centralize one helper (e.g. `resolveLocaleFromHeader(header)` in `src/lib/utils/`, exported for the three filters) and use it everywhere; delete the duplicated parsing.
- **Papercut:** in `.env.example`, set `DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/capacity` so the README's "dev defaults work" is true after `cp .env.example .env`.
- **Flake factory:** make the root script sequential in `package.json`: `"test": "pnpm test:unit && pnpm test:int && pnpm test:e2e"` — three suites sharing one live database never run at the same time.

---

## Acceptance criteria

1. `pnpm lint`, `pnpm typecheck` green.
2. `pnpm test:unit` green, coverage gate ≥ 90/90. `pnpm test:int` green **including the new poison-row, missing-lock-row, and post-deadline confirm/cancel tests**. `pnpm test:e2e` green.
3. Root `pnpm test` (now sequential) passes **twice in a row**.
4. Greps: `recordTransition` and `recordIdempotentReplay` have production call sites (>0 outside specs); `setDrift`/`setDbPoolConnections` gone; ADR-0023 status contains "Accepted"; ADR-0024 exists; the three named clipped comments are repaired and no `*/`-terminated mid-sentence fragments remain in the touched files; `.env.example` carries the working `DATABASE_URL`.
5. Live re-check (compose DB): boot, confirm a fresh submit → confirm flow still behaves, and a manually pre-expired request returns 409 EXPIRED on confirm.
6. `pnpm reconcile` exits zero after all suites.

**Verification:** run every criterion in order; attach the command outputs, the new test results, and the grep results to the completion report. Do not commit — the owner handles all git state.

---

## Completion report (2026-12-02)

All five phases executed; every acceptance criterion verified. Highlights and deviations:

- **C1 (poison row):** skip-and-continue required a deeper fix than the catch alone — `findFirst` re-selected the poison candidate forever, starving the queue, so already-attempted ids are now excluded **in the candidate query** (`id: { notIn }`). The plan's test design was adjusted accordingly: the poison candidate and the healthy one need separate customers (one deleted quota row poisons both requests sharing it). New tests: poison isolation (second request expires, counters returned, one warn + one `sweep_poison_total` increment, reconcile zero drift) and the missing-lock-row upsert test.
- **C2 (missing lock row):** create-if-missing upsert before the CAS; the integration test deletes the row and the sweep proceeds.
- **S2 (stale-confirm):** `confirm`/`cancel` run the best-effort lazy expiry (ADR-0022 clock) before the guarded transition, both wrapped in `withRetry` (C3). Killing tests in `transitions.spec.ts` (post-deadline confirm AND cancel → 409 with `EXPIRED` in `data`, counters released). Pre-existing race tests re-derived to the new deterministic seam: a post-deadline reservation can no longer be confirmed — the confirm's own lazy expiry races the explicit expire call on the same guarded transition (`worker.spec`, `races.spec` updated accordingly, exactly-once still pinned by the single-terminal-event assertions).
- **C4/C5:** `P2028` (Prisma transaction timeout) added to `RETRYABLE_CODES`; `@Max(Number.MAX_SAFE_INTEGER)` on `quantity`.
- **T3:** `recordTransition` wired at all four event-write sites (`reserved`/`rejected`/`confirmed`/`cancelled`/`expired` via the transition type) and `recordIdempotentReplay` in the replay path — this required injecting `MetricsService` into `RequestsService` (it was never injected; the unit spec got a metrics stub). `setDrift`/`setDbPoolConnections` and their gauges deleted; ADR-0016 carries the dated owner-revision note.
- **T2 (comment repair):** all 86 clipped comments rewritten to full ≤2-line statements (0 `* *` fragments remain).
- **T1/S4/T5:** ADR-0023 flipped to Accepted; ADR-0024 (language choice) written and indexed; `resolveLocaleFromHeader` centralized in `src/lib/utils/locale.ts`, used by all three filters; `.env.example` carries the working `DATABASE_URL`; `pnpm test` is sequential (`test:unit && test:int && test:e2e`).
- **Live re-check (criterion 5):** booted via the compose image (rebuilt — the earlier live checks had been served by the pre-plan-009 image, which is why the first stale-confirm appeared to pass; the fresh build confirms the fix): fresh submit → `RESERVED` → confirm → `CONFIRMED`; pre-expired reservation → confirm → **409 TERMINAL_STATE_CONFLICT, data.status EXPIRED**, read-back `EXPIRED`. My probe rows were removed afterwards and the dev database's derived counters were **recomputed from source records** (a careless blanket zeroing caused negative drift first — corrected) → `pnpm reconcile` exits 0.
- **Chain (criteria 1–3):** lint ✓, typecheck ✓, unit 311/311 (coverage 99.18% lines / 93.60% branches, gate ≥90) ✓, integration 50/50 (incl. the three new tests) ✓, e2e 40/40 ✓, sequential `pnpm test` green **twice in a row** ✓, reconcile zero drift ✓.
