# 0008 — Expiry time rules: absolute instants, database clock, no grace period

**Status:** Accepted (project owner, 2026-11-29) — the database-clock part is superseded by [ADR 0022](0022-expiry-reference-instant-application-clock.md) (owner decision, 2026-12-01).

**Context:** Expiry must be decided under clock skew between instances, multiple time zones, and outages. Three questions: which clock is authoritative, what customers send, and whether Reservations whose deadline passed during an outage get extra time.

**Decision:** All timestamps are absolute instants — `timestamptz` in UTC, never naive local times; the database session timezone is pinned to UTC. Expiry is evaluated by the database: `expiry ≤ now()` runs in SQL against the DB clock — one clock authority; skewed application instances decide nothing about correctness. Customers send durations (`reservationTtlSeconds`), never wall-clock times; the system computes the expiry. The TTL defaults to 15 minutes from configuration; a request may only shorten it. After an outage, Reservations whose Expiry passed expire with their true deadlines — the clock is never paused or extended.

**Alternatives:** Application-clock evaluation (rejected: skewed instances would decide correctness). Naive local timestamps (rejected: timezone-ambiguity bugs). Customer-supplied deadlines (rejected: two clock domains). A grace period after outages (rejected: weakens the bounded Reservation guarantee, requires the system to self-diagnose outages, and invites abuse to keep Reservations alive).

**Consequences:** The expiry race and all time arithmetic are timezone-immune; the sweep drains downtime backlogs with true deadlines and the event log explains the recovery. A customer who never retries loses the Reservation — recovery is one resubmission. See [lifecycle](../domain/lifecycle.md).
