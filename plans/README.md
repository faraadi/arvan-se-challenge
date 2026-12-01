# Implementation Plans

Task-specific, executable plans in the AGENTS.md §13 format. Sequenced: each plan lists its dependencies.

**Execution flow:** a cheap executor model runs one plan → the senior reviewing agent verifies it against its acceptance criteria and **writes the review to a file outside the repo** — `/tmp/opencode/reviews/<NNN>-review.md` (verdict, verified command evidence, findings by severity, required fixes with file paths and exact changes) → the project owner routes that file to the executor, who applies the fixes → the owner commits → the plan's state flips to DONE → the next plan starts. **The reviewing agent never edits project files** (owner rule, 2026-11-30) — findings travel only through the review file.

**Rules for every executor (repeated in each plan):** git belongs to the project owner only — never `git add`, stage, or commit. Never modify, stage, or delete files outside your plan's file list; the owner and other agents may be working in parallel. Run every verification command before reporting done — **never weaken, skip, or delete a test to make it pass**; fix the code or report the failure honestly, and the reviewer checks real command output, not prose summaries. Read the documents listed under "Read first" before touching anything. Plan steps must respect the AGENTS.md §8/§10 code-organization conventions at planning time (owner-confirmed 2026-12-01) — constants, types, utils, config access, logging, and comments are shaped by them before a plan is written, not retrofitted after.

| # | Plan | Summary | State |
|---|---|---|---|
| 001 | [Scaffold & tooling](001-scaffold-and-tooling.md) | pnpm + Node 24, ESLint (stylistic + boundaries) + Vitest config, docker + compose + CI, validated bootstrap | DONE |
| 002 | [Schema, migrations, seed](002-schema-migrations-seed.md) | all tables with enums/CHECKs/partial index, idempotent seed, reconcile CLI | DONE |
| 003 | [Shared library & ops endpoints](003-shared-library.md) | lib/ (prisma, logger, i18n en/fa, envelope, guards), health/metrics/throttling | DONE |
| 004 | [Catalog, capacity, contracts](004-catalog-capacity-contracts.md) | reference-data reads, increment-then-verify reservation primitives, unit tests | DONE |
| 005 | [Requests: submit, transitions, events](005-requests-submit-and-transitions.md) | the aggregate, six gates, idempotency, confirm/cancel/expireOne, the race suite | DONE |
| 006 | [Expiry worker & recovery](006-expiry-worker.md) | worker_lock lease, claim loop, backlog drain, redundant-run tests | DONE |
| 007 | [API layer](007-api-layer.md) | all 9 endpoints with DTOs + OpenAPI, dual pagination, e2e journey | DONE (2026-12-01) |
| 008 | [Finalization](008-finalization.md) | convention hardening: nine code conventions + lint guardrails, Scalar API reference, root README quickstart, full CI chain, evaluator walkthrough | DONE (2026-12-01) |
| 009 | [Pre-submission fixes](009-pre-submission-fixes.md) | sweep poison-row + missing-lease resilience, strict post-deadline confirm/cancel, comment repair, dead-metrics cleanup, ADR-0023 accept + ADR-0024, hygiene batch | DONE |

Time budget (owner-set): **3–4 hours total**; plans are sized for ~25–30 minutes each. Plans 005 and 007 are the heaviest — their internal phases are sized so sub-agents can take one phase each, giving a built-in verification layer.
