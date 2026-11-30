# 0021 — Serialization boundary: class-transformer response DTOs

**Status:** Accepted (project owner, 2026-11-30)

**Context:** ORM models must not leak into API responses (AGENTS.md §8). Field exposure, serialization, and type coercion need one explicit boundary per endpoint — and the owner chose class-transformer as the mechanism.

**Decision:** Every HTTP response is shaped by a dedicated **response DTO** in the module's `dto/` folder (`<name>-response.dto.ts`, e.g. `RequestResponseDto`). Controllers transform service results with class-transformer — `plainToInstance(XResponseDto, entity, { excludeExtraneousValues: true })` through the shared `lib/dto/serialize.ts` helper, where the whitelist option lives exactly once. **A field exists on the wire only if the DTO declares `@Expose()` on it** — new entity columns cannot leak without a deliberate DTO change.

- Entities never carry wire decorators; services never import `dto/` — entities flow up untouched, controllers are the boundary.
- **Pinned coercions on the DTOs:** bigint quantities → `@Transform(({ value }) => Number(value))` (JSON serialization of BigInt would throw; all values sit far inside the 2^53 safe range); timestamps → `@Transform(({ value }) => value?.toISOString() ?? null)` (RFC 3339 UTC strings, [ADR 0008](0008-expiry-time-rules.md)).
- Response DTOs are the **only** schemas `@nestjs/swagger` uses for 200 responses.

**Alternatives:** hand-written mapper functions per DTO (rejected by the owner in favor of the declarative mechanism); `@Expose`/`@Exclude` on the ORM models themselves (rejected: wire concerns smeared onto domain models, and exclusivity is easy to get silently wrong); transform interceptors (rejected: far from the endpoint, implicit, hard to trace).

**Consequences:** One reviewable file per wire shape; the e2e suite asserts the whitelist — no response ever carries a field outside its DTO (`idempotencyKey`, `payloadHash`, and foreign ids are invisible by construction). See [api](../design/api.md), [modules](../design/modules.md), and plan 007.
