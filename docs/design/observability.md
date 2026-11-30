# Observability

The challenge requires that behavior after recovery is explainable and inspectable. This document turns that into concrete tools — and starts with where to find them.

## The toolbox (find it fast)

> **Decision — the toolbox must be discoverable (project owner, 2026-11-30).** Anyone running the project finds every operational tool in one place:

| Tool | Where | What it answers |
|---|---|---|
| `GET /healthz` | root, unauthenticated | is the process up (liveness) |
| `GET /readyz` | root, unauthenticated | is the database reachable (readiness — the load balancer pulls the instance when it fails) |
| `GET /metrics` | root, Prometheus format | rates, latencies, guard rejections, sweep activity, drift gauge |
| `logs/app-*.jsonl` | rotating files, one JSON line per event | who did what, when — filter by `requestId` |
| `npm run reconcile` | CLI | are the maintained counters equal to the facts (both drift checks from [schema](database-schema.md)) |
| `npm run test` | CLI | the full suite incl. the race matrix ([testing strategy](../testing/strategy.md)) |

Root README quickstart repeats this table (Phase 4). Health and metrics live at root level, **not** under `/v1/` — they are the ops surface, not the API contract (project owner, 2026-11-30).

## Logging

> **Decision — structured JSON logs in rotating files (project owner, 2026-11-30).** pino writes JSON lines to rotating files (daily rotation, retention configurable; containers can switch the transport to stdout via env). Levels: `http`, `info`, `warn`, `error`, `fatal` (`debug` in development). Every line carries at least:

```json
{
  "requestId": "…",
  "timestamp": "…",
  "level": "http",
  "context": "RequestsService.submit",
  "message": "human-readable text",
  "metadata": { }
}
```

- `context` is the class name, module, or service method where the line was created; `metadata` carries attached objects and arrays from that point.
- The request log line (pinned in [API](api.md)) is emitted at level `http`: method, path, status, duration, customerId, requestId.
- `requestId` flows end to end: generated per request (`X-Request-Id` honored when supplied), attached to logs and to Request Events' context.
- **Never logged:** API keys, raw payloads.

## Metrics (`prom-client` → `/metrics`)

- HTTP: request counter and latency histogram labeled by route template, method, status — never raw ids (cardinality discipline: bounded label sets only).
- Domain: transitions counter by type; **guard rejections by reason code**; idempotent replays; lazy expiries.
- Sweep: cycles run / skipped (worker_lock lease), expired transitions, no-op repeats.
- Health of the data: reconciliation drift gauge (expected 0 — alert above), DB pool utilization.

## Rate limiting and throttling

> **Decision — throttling on critical endpoints (project owner, 2026-11-30).** `@nestjs/throttler`:

- Global default: 300 requests/min per API key.
- Stricter buckets where the guarded transactions are expensive: `POST /v1/requests` 30/min; confirm and cancel 30/min; capacity view 120/min.
- Exceeded → `429` with the envelope (`error: RATE_LIMITED`) and a `Retry-After` header.
- In-memory store in v1: the limit is per-instance (an approximation under multi-instance deployment). A shared store would be a new documented decision — no Redis without a requirement (AGENTS.md §7.5).

## The explainability kit

When an operator reviews an incident, three artifacts answer everything, all queryable by request or customer:

1. **The Request Event timeline** — per-request, append-only ([entities](../domain/entities.md)); the authoritative who-did-what-when of the domain.
2. **Reconciliation output** — `npm run reconcile`; drift proves or disproves counter integrity.
3. **Logs and metrics for the window** — `requestId` correlation; guard rejections by code; sweep activity.

Suggested alerts: readiness failing; 5xx rate; drift gauge above zero; sweep silent while stale Reserved requests exist.

## Deliberately minimal in v1

No OpenTelemetry tracing (single service; noted in the scaling path), no dashboards-as-code. The four tools above already satisfy the challenge's inspectability requirement.
