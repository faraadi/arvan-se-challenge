# 0015 — API contract conventions

**Status:** Accepted (project owner, 2026-11-30)

**Context:** The HTTP surface needed one set of conventions — versioning, response shape, controller duties, documentation discipline, status codes — decided with the project owner while designing the API (topic 14).

**Decision:**
- **URL versioning:** all endpoints live under `/v1/`; breaking changes require a new prefix, never in-place mutation.
- **One response envelope everywhere** — success and error, every status code: `{ data, meta, ok, message?, error? }`, applied by a single interceptor + exception filter in `lib/http`; no controller or service builds it by hand.
- **Message localization:** `message` strings come from i18n catalogs — **English and Persian**, selected by `Accept-Language`, fallback English. Never hard-coded.
- **Every request passes through a controller:** controllers own payload/params/query validation, access policy (the caller must own the resource), OpenAPI annotations, and envelope mapping; services own business; repositories own data.
- **OpenAPI discipline:** every endpoint is annotated with path, method, payload/params/query schemas, tags, description, summary, an example 200 and at least one example non-200 response (envelope-shaped); the generated spec at `/docs` is the wire-name contract.
- **Creation status codes:** first creation → `201` (Reserved and Rejected are both persisted outcomes); same key + same payload replay → `200`; same key + different payload → `409`.
- **Pagination by audience:** cursor mode (`cursor` + `since`, keyset on `(createdAt, id)`) for machine consumers — stable pages, no duplicates or gaps; offset mode (`limit` + `offset`, with `total`) for human-facing panels; both on `GET /v1/requests`, mixing → `400`; catalog uses offset.
- **Product-level availability:** `maxOrderableUnits = floor(min over bundle resources of available ÷ per-unit)` — derived, advisory, matches what submit would reject on.
- **Cross-customer isolation:** foreign request ids → `404`, never `403` — no existence leak.
- **HTTP request logging:** one structured line per request — method, path, status, duration, customerId, requestId; keys and payloads never logged.

**Alternatives:** offset-only pagination (rejected: duplicates and gaps for pollers); 403 for foreign resources (rejected: existence leak); a separate error shape (rejected: two shapes to document and parse).

**Consequences:** One decision record for the whole HTTP surface; [api](../design/api.md) keeps the operational detail and links here.
