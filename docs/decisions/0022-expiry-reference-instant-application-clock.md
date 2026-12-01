# 0022 — Expiry reference instant is application-supplied

**Status:** Accepted (project owner, 2026-12-01). Supersedes the database-clock part of [ADR 0008](0008-expiry-time-rules.md).

**Context:** ADR 0008 requires expiry to be evaluated by the database — `expiry ≤ now()` in SQL against the DB clock — so that skewed application instances decide nothing about correctness. ADR 0014 requires all application data access to be Prisma ORM and bans raw SQL; Prisma cannot express `now()` in a `where` predicate. Plan 005 implemented the expiry guard as a status-preconditioned `updateMany` with `expiry: { lte: reference }`, where `reference` is `new Date()` from the expiring instance. The comparison runs in SQL, but the reference instant comes from the application. The two accepted decisions conflict, and plan 006's sweep must inherit an explicit resolution.

**Decision:** Keep the application-supplied reference instant. Expiry timestamps remain absolute instants; the guard remains one atomic SQL `updateMany`, so the database still arbitrates the transition and the at-most-once guarantee is unchanged. Every application instance must run a synchronized clock (NTP). The system accepts that clock skew shifts expiry timing by the skew; it does not add raw SQL or a database-clock round-trip to the expiry path. Customers still send durations (`reservationTtlSeconds`), never wall-clock deadlines.

**Alternatives:** (1) One `SELECT now()` per expiry claim and lazy read via Prisma `$queryRaw` — rejected by the project owner: it puts raw SQL into application code against ADR 0014 and adds a round-trip; (2) a raw-SQL guarded update — rejected for the same reason.

**Consequences:** ADR 0008's single-clock-authority guarantee is narrowed: the database owns the atomic comparison but not the reference instant. Clock skew becomes an operational concern mitigated by NTP; race safety and single-transition semantics are unaffected because they depend on the guard and transaction, not on which clock supplies the instant. Plan 006's sweep uses `requests.expireOne` and inherits this rule. See [lifecycle §Time & clocks](../domain/lifecycle.md#time--clocks).
