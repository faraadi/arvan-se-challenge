# API Contracts

REST over HTTP, JSON, **versioned under `/v1/`** — every endpoint path carries the version prefix; breaking changes require a new prefix. Integration is inbound-only ([ADR 0004](../decisions/0004-inbound-only-integration.md)) — external systems poll this contract. OpenAPI is generated with `@nestjs/swagger` — the raw document at `/docs-json`, the UI served by the Scalar API reference at `/docs` (caveat: Scalar's page loads its assets from `cdn.jsdelivr.net`, so the UI renders with internet access; the raw spec is offline-safe); this document pins the semantics, the generated spec pins the wire names. All contract conventions are recorded in [ADR 0015](../decisions/0015-api-contract-conventions.md). Follows the [lifecycle](../domain/lifecycle.md), [allocation algorithm](allocation-algorithm.md), and [database schema](database-schema.md).

## Identity (stand-in)

`Authorization: Bearer <api-key>` — the middleware SHA-256-hashes the presented token and looks up the customer by `apiKeyHash` ([schema](database-schema.md)); unknown key → `401`. This is the documented stand-in; production identity must come from a trusted authentication context (AGENTS.md §10).

## Response envelope — every response

Every response — success or error, every status code — carries the same shape:

```json
{
  "data":   { },
  "meta":   { },
  "ok":     true,
  "message": "optional human text",
  "error":  "MACHINE_CODE"
}
```

- **`data`** — the main entity (or list) returned by the controller; `null` on errors.
- **`meta`** — everything that is not the main entity: pagination (cursor mode: `nextCursor`, `hasMore`; offset mode: `limit`, `offset`, `total`), counters, advisory notices.
- **`ok`** — `true` on success, `false` on any error.
- **`message`** — optional human text, localized: **English and Persian**, selected by `Accept-Language` with English fallback, from the i18n catalogs ([ADR 0015](../decisions/0015-api-contract-conventions.md)).
- **`error`** — the machine error code; present only when `ok` is false. Codes are the domain reason codes from [ADR 0009](../domain/product-and-contract-model.md) (`PRODUCT_INACTIVE`, `NOT_OFFERED_IN_REGION`, `CAPACITY_POOL_MISSING`, `QUANTITY_NOT_MULTIPLE`, `EXCEEDS_MAX_PER_REQUEST`, `NO_QUOTA_ROW`, `ACTIVE_REQUEST_CAP_REACHED`, `QUOTA_CEILING_EXCEEDED`, `INSUFFICIENT_CAPACITY`), the boundary codes (`INVALID_BODY`, `UNKNOWN_PRODUCT`, `UNKNOWN_REGION`, `MISSING_IDEMPOTENCY_KEY`, `QUANTITY_BELOW_MINIMUM`, `INVALID_QUERY`), and the transport codes (`IDEMPOTENCY_CONFLICT`, `TERMINAL_STATE_CONFLICT`, `NOT_FOUND`, `UNAUTHORIZED`, `RATE_LIMITED`).

The envelope is applied by a single interceptor and exception filter in `lib/http` — no controller or service ever builds it by hand.

- Field names are camelCase; quantities are in Base Units (millicores for CPU — [resource model](../domain/resource-model.md)); timestamps serialize as UTC RFC 3339 ([ADR 0008](../decisions/0008-expiry-time-rules.md)).
- Every response is shaped by a dedicated response DTO transformed with class-transformer — a wire field exists only where the DTO declares `@Expose()`; ORM models never reach the API ([ADR 0021](../decisions/0021-response-dtos-serialization-boundary.md)).
- Boundary validation rejects malformed payloads before any domain logic runs: no Request row, key untouched ([ADR 0009](../decisions/0009-persisted-rejection-outcomes.md)).

## Controller duties

Every request passes through a controller; nothing reaches a service method directly. Controllers own exactly the HTTP concerns: payload/params/query validation (class-validator DTOs), access policy (the caller must own the resource), OpenAPI annotations, and mapping service results to response DTOs and the envelope via class-transformer ([ADR 0021](../decisions/0021-response-dtos-serialization-boundary.md)). Business rules belong to services; data access belongs to repositories — the three-layer split is defined in [modules](modules.md).

## OpenAPI discipline

Each endpoint carries: path and method, payload schema (`@ApiBody` + DTO), params and query schemas (`@ApiParam` / `@ApiQuery`), tags (`@ApiTags`, grouped per resource: Regions, Products, Capacity, Requests, Request Events), description and summary (`@Operation`), an example `200` response, and at least one example non-200 response (`@ApiResponse`, envelope-shaped). The generated spec at `/docs` is the wire-name contract — reason codes, statuses, and field names match this document.

## HTTP request logging

Every incoming request logs one structured line: method, path, status code, duration in ms, customerId, requestId. API keys and raw payloads are never logged. Implementation lives in `lib/http`; the log contract is defined in [observability](observability.md).

## Endpoints

| Method + path | Purpose |
|---|---|
| `GET /v1/regions` | active regions |
| `GET /v1/products?region={code}` | catalog for a region: sales policy + per-unit bundle (limit/offset) |
| `GET /v1/capacity?region={code}` | availability view — advisory (invariant 3) |
| `POST /v1/requests` | create: the six gates run here |
| `GET /v1/requests` | own history — filters; cursor pagination for pollers, offset for panels |
| `GET /v1/requests/{id}` | one request; lazy expiry runs first |
| `GET /v1/requests/{id}/events` | append-only timeline |
| `POST /v1/requests/{id}/confirm` | Reserved → Confirmed |
| `POST /v1/requests/{id}/cancel` | Reserved → Cancelled |

Health/readiness/metrics endpoints are defined in the [observability](observability.md) document.

### POST /v1/requests

Headers: `Authorization`; `Idempotency-Key` (required, opaque). Body: `{ productSku, regionCode, quantity, reservationTtlSeconds? }` — the TTL override may only shorten the configured default.

First creation → **201 Created** carrying the persisted outcome in `data`: status `reserved` (with `expiry`) or `rejected` (with `reasonCode`). Replay of the same key + same payload → **200 OK** with the original request and its current status — nothing is re-created. Payload equality is evaluated over the **effective reservation terms** — `productSku`, `regionCode`, `quantity`, and the effective TTL after clamping to the server default — so an absent `reservationTtlSeconds` and an explicit value equal to the default replay as the same request. Idempotency keys are retained indefinitely, so replays work at any time ([ADR 0019](../decisions/0019-idempotency-keys-retained-indefinitely.md)). Same key + different payload → **409** with `error: IDEMPOTENCY_CONFLICT`. Transient infrastructure failure → `5xx`; nothing persisted; the same key is safe to reuse ([failure & recovery](../domain/failure-and-recovery.md)).

### GET /v1/capacity?region=

Per resource in `data`: `total`, `reserved`, `allocated`, `available` — advisory; the authoritative check is the increment-then-verify inside the submit transaction (invariant 3).

Per product: `maxOrderableUnits = floor(min over bundle resources of available ÷ quantityPerUnit)` — zero when any bundle resource is exhausted. A derived, advisory read; no locks. This is what requirement 1 ("view product capacity status") shows the customer: the same bottleneck resource that yields zero here produces `INSUFFICIENT_CAPACITY` at submit.

### GET /v1/requests

Shared filters: `status` (single value), `productSku`. Pagination comes in two modes, picked by the consumer:

- **Cursor mode — polling and automation:** `cursor` (base64 of `createdAt, id`) + `since` (RFC 3339, created at or after). Pages are anchored to the last row's sort key — stable under concurrent inserts, no duplicates, no gaps. `meta` carries `{ nextCursor, hasMore }`. Pollers back off exponentially; there is no push by design ([ADR 0004](../decisions/0004-inbound-only-integration.md)).
- **Offset mode — human-facing browsing (panels):** `limit` + `offset`, `meta` carries `{ limit, offset, total }` — one indexed COUNT gives the panel its "page x of y".

Both modes live on `GET /v1/requests`; presenting both `cursor` (or `since`) and `offset` in one call → `400 INVALID_QUERY`. The `(customerId, createdAt)` index backs both. `limit` is shared: default 50, max 200.

### The comeback flow ([failure & recovery](../domain/failure-and-recovery.md) obligation)

Resubmitting the terms of an Expired Request is one call: `POST /v1/requests` with the same body and a **new** Idempotency-Key. The Expired Request remains in history with its full timeline.

### GET /v1/requests/{id} — response fields

`data` carries: `id`, `status`, `productSku`, `regionCode`, `quantity`, `expiry` (while Reserved), `reasonCode` (when Rejected), `createdAt`, `updatedAt`. A stale Reserved request is expired first, so reads are deterministic.

A request id belonging to another customer returns **404 Not Found** with `error: NOT_FOUND`, never 403 — no existence leak through the API.

### POST /v1/requests/{id}/confirm and /cancel

`200` on success with the updated request in `data`; `409` on terminal-state conflicts with `error: TERMINAL_STATE_CONFLICT`, `data` carrying the request's current status — no exceptions, including repeats of the action that produced the terminal state.

## Status-code map

| Code | When |
|---|---|
| `200` | reads, replays, successful actions |
| `201` | first creation (Reserved or Rejected — both are persisted outcomes) |
| `400` | boundary validation (no Request row, key untouched); mixed pagination params |
| `401` | unknown API key |
| `404` | unknown id, or id owned by another customer |
| `409` | idempotency-key mismatch; actions on terminal states |
| `429` | rate limit exceeded — back off and retry (`Retry-After`; limits: [observability](observability.md)) |
| `5xx` | transient infrastructure failure — retry-safe, nothing persisted |

## Deliberately absent

No waitlist or queue ([ADR 0012](../decisions/0012-first-come-first-served-allocation.md)). No outbound webhooks ([ADR 0004](../decisions/0004-inbound-only-integration.md)). No authentication management, billing, or provisioning (out of scope). No customer-facing capacity editing in v1 (internal operations only).
