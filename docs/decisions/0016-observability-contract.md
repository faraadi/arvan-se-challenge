# 0016 — Observability contract

**Status:** Accepted (project owner, 2026-11-30)

**Context:** The challenge requires that behavior after recovery be explainable and inspectable. The owner pinned the log format, demanded a discoverable toolbox, and required throttling on critical endpoints.

**Decision:**
- **Structured JSON logs in rotating files** (pino, daily rotation, retention via env; containers may switch transport to stdout via env). Every line carries `requestId`, `timestamp`, `level` (`http | info | warn | error | fatal`), `context` (class, module, or service method), `message`, `metadata`. Request lines are level `http`. API keys and raw payloads are never logged.
- **Health at root level, not `/v1/`:** `/healthz` (liveness) and `/readyz` (readiness — DB roundtrip; the load balancer pulls a failing instance); `/metrics` exposes Prometheus format.
- **The toolbox must be discoverable:** a tools table — health, metrics, log files, `pnpm reconcile`, the test suite — sits at the top of [observability](../design/observability.md) and repeats in the root README.
- **Throttling on critical endpoints** (`@nestjs/throttler`): 300/min global per API key; 30/min on submit/confirm/cancel; 120/min on the capacity view. Exceeded → `429` with the envelope (`error: RATE_LIMITED`) and `Retry-After`. In-memory store in v1 — a per-instance approximation; a shared store would be a new decision (no Redis without a requirement, AGENTS.md §7.5).
- **Metrics:** transitions by type, guard rejections by reason code, sweep cycles (run / skipped via the `worker_lock` lease), idempotent replays, reconciliation drift gauge, DB pool — route-template labels only, bounded cardinality.
- **Owner revision (2026-12-02):** transitions and replay counters are wired at their production call sites; the drift gauge and DB-pool series are removed — drift is served by the reconcile CLI, pool state by database tooling.

**Alternatives:** stdout-only logging (rejected by the owner: rotating files required); health under `/v1/` (rejected: ops surface, not API contract); Redis-backed rate limiting (rejected for v1: no requirement).

**Consequences:** The explainability kit — the request event timeline, the reconcile CLI, and logs queryable by `requestId` — is fully inspectable per request; alerting suggestions live in [observability](../design/observability.md).
